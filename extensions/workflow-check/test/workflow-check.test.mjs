import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createWorkflowCheckTool } from '../src/tools/workflow-check.ts';
import { checkWorkflow, recordWorkflow, main as cliMain } from '../src/core/flow-check.ts';
import { createWorkflowRecordTool } from '../src/tools/workflow-record.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pi-workflow-tool-'));
  const dir = join(root, 'change with spaces');
  mkdirSync(dir);
  mkdirSync(join(root, 'src'));
  const contract = readFileSync(new URL('../../../skills/subagent-artifact-contracts/SKILL.md', import.meta.url), 'utf8');
  const template = contract.split('### `plan.md`')[1].split('### `apply.md`')[0].match(/```markdown\n([\s\S]*?)\n```/)[1];
  writeFileSync(join(dir, 'plan.md'), template.replaceAll('/absolute/workspace/root', root));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tool = createWorkflowCheckTool();
  const run = (params, signal) => tool.execute('test', params, signal, undefined, { cwd: root });
  return { root, dir, tool, run };
}

test('checks a plan using only path and phase without writing receipts or files', async (t) => {
  const f = fixture(t);
  const before = readFileSync(join(f.dir, 'plan.md'));
  const result = await f.run({ change_dir: '@change with spaces', phase: 'plan' });
  assert.equal(result.isError, false);
  assert.equal(result.details.status, 'PASS');
  assert.equal(result.details.contract_count, 1);
  assert.match(result.content[0].text, /PASS plan/);
  assert.ok(result.content[0].text.includes(result.details.plan_sha256), 'Digest must be model-facing, not only UI metadata');
  assert.deepEqual(readdirSync(f.dir), ['plan.md']);
  assert.deepEqual(readFileSync(join(f.dir, 'plan.md')), before);
});

test('reports structural failures as BLOCKED with the exact diagnostic', async (t) => {
  const f = fixture(t);
  const plan = join(f.dir, 'plan.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('- Contract: The source module returns one.', '- Contract:'));
  const result = await f.run({ change_dir: f.dir, phase: 'plan' });
  assert.equal(result.isError, true);
  assert.equal(result.details.status, 'BLOCKED');
  assert.match(result.content[0].text, /MINI-001 missing Contract/);
});

test('retains receipt requirements for later boundaries without generating approval', async (t) => {
  const f = fixture(t);
  for (const phase of ['apply', 'verify', 'deliver']) {
    const result = await f.run({ change_dir: f.dir, phase });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Missing flow.json/);
  }
  assert.deepEqual(readdirSync(f.dir), ['plan.md']);
});

test('rejects mutating actions, unknown fields, missing phases, and symlink redirects', async (t) => {
  const f = fixture(t);
  for (const params of [
    { change_dir: f.dir, phase: 'authorize' },
    { change_dir: f.dir, phase: 'plan', action: 'authorize' },
    { change_dir: f.dir },
    { change_dir: '' , phase: 'plan' },
  ]) {
    await assert.rejects(() => f.run(params), /Invalid workflow_check/);
  }
  const alias = join(f.root, 'alias');
  symlinkSync(f.dir, alias);
  const result = await f.run({ change_dir: alias, phase: 'plan' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Unexpected symlink/);
});

test('orchestrator records the lifecycle without shell commands and retains independence and drift gates', async (t) => {
  const f = fixture(t);
  const queued = [];
  const record = createWorkflowRecordTool(async (path, callback) => { queued.push(path); return callback(); });
  const run = (params) => record.execute('record', { change_dir: f.dir, ...params }, undefined, undefined, { cwd: f.root });
  const checked = await f.run({ change_dir: f.dir, phase: 'plan' });
  const mismatched = await run({ action: 'authorize', author: 'j0k3r', reference: 'user:approval', plan_sha256: '0'.repeat(64) });
  assert.equal(mismatched.isError, true);
  assert.match(mismatched.content[0].text, /digest mismatch/);
  await run({ action: 'authorize', author: 'j0k3r', reference: 'user:approval', plan_sha256: checked.details.plan_sha256 });
  assert.equal((await f.run({ change_dir: f.dir, phase: 'apply' })).details.status, 'PASS');
  const file = join(f.root, 'src/code.js');
  writeFileSync(file, 'export default 1;');
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001 implemented\n');
  await run({ action: 'candidate', executors: ['implementation-session'], files: [file] });
  assert.equal((await f.run({ change_dir: f.dir, phase: 'verify' })).details.status, 'PASS');
  writeFileSync(join(f.dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n| MINI-001 | behavior test | PASS |\n');
  const dependent = await run({ action: 'verify', executor: 'implementation-session' });
  assert.equal(dependent.isError, true);
  assert.match(dependent.content[0].text, /independent/);
  await run({ action: 'verify', executor: 'review-session' });
  assert.equal((await f.run({ change_dir: f.dir, phase: 'deliver' })).details.status, 'PASS');
  assert.ok(queued.every((path) => path === join(f.dir, 'flow.json')));
  writeFileSync(file, 'export default 2;');
  assert.equal((await f.run({ change_dir: f.dir, phase: 'deliver' })).details.status, 'BLOCKED');
  await assert.rejects(() => run({ action: 'authorize', executor: 'review-session' }), /Invalid workflow_record/);
  await assert.rejects(() => run({ action: 'toString' }), /Invalid workflow_record/);
  await assert.rejects(() => run({ action: 'candidate', executors: 'session', files: [file] }), /Invalid workflow_record/);
});

test('oversized diagnostics can be retrieved without losing data', async (t) => {
  const f = fixture(t);
  const plan = join(f.dir, 'plan.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('## Execution Scope', `## Execution Scope\n- Root: /${'a'.repeat(10000)}`));
  let offset = 0;
  let diagnostic = '';
  for (;;) {
    const result = await f.run({ change_dir: f.dir, phase: 'plan', diagnostic_offset: offset });
    assert.equal(result.isError, true);
    const page = result.content[0].text.split('\nDiagnostic range ')[0];
    assert.ok(page.length <= 4000);
    diagnostic += page;
    if (result.details.next_offset === undefined) {
      assert.equal(diagnostic.length, result.details.diagnostic_total);
      break;
    }
    offset = result.details.next_offset;
  }
  assert.match(diagnostic, /flow-check: BLOCKED/);
});

function stagedFixture(t) {
  const f = fixture(t);
  const mini = (id, depends) => `## ${id}: work\n- Contract: Implement agreed behavior\n- Acceptance: Behavior matches the contract\n- Canonical sources: User request\n- Validation: node --test\n- Depends on: ${depends}\n`;
  const path = join(f.dir, 'plan.md');
  const original = readFileSync(path, 'utf8');
  const start = original.indexOf('## MINI-001');
  const end = original.indexOf('## Risks & Constraints');
  const contract = join(f.root, 'src/contracts/messages.md');
  mkdirSync(join(f.root, 'src/contracts'));
  const plan = original.slice(0, start)
    + mini('MINI-001', 'None') + mini('MINI-002', 'MINI-001')
    + mini('MINI-003', 'MINI-001') + mini('MINI-004', 'MINI-002, MINI-003')
    + `## Apply Sequence\n- Preparation: MINI-001\n- Integration: MINI-004\n`
    + `## Parallel Units\n- UNIT-SERVER: MINI-002 | Writable: ${f.root}/src/actions.ts ; ${f.root}/src/server-tests/**\n- UNIT-UI: MINI-003 | Writable: ${f.root}/src/component.tsx\n`
    + `## Integrated Validation\n- Owner: Integration worker\n- Command: node --test\n`
    + `## Project Contracts\n- ${contract}\n` + original.slice(end);
  writeFileSync(path, plan);
  const authorize = () => recordWorkflow(f.dir, 'authorize', { author: 'fixture', reference: 'user approval', plan_sha256: checkWorkflow(f.dir, 'plan').plan_sha256 });
  const summaries = () => {
    for (const name of ['apply-preparation.md', 'apply-UNIT-SERVER.md', 'apply-UNIT-UI.md', 'apply-integration.md']) {
      writeFileSync(join(f.dir, name), '## Workflow Status\n- Status: READY\n- Blockers: None\n');
    }
  };
  return { ...f, path, plan, contract, authorize, summaries };
}

test('supports preparation, same-directory independent files and final integration without new phases', (t) => {
  const f = stagedFixture(t);
  f.authorize();
  checkWorkflow(f.dir, 'apply'); // Contract creation is authorized preparation, not a planning write.
  writeFileSync(f.contract, '# Message contract\n');
  f.summaries();
  const options = { executors: ['prep', 'server', 'ui', 'integration'], files: [f.contract] };
  recordWorkflow(f.dir, 'candidate', options);
  checkWorkflow(f.dir, 'verify');
  for (const executor of options.executors) {
    assert.throws(() => recordWorkflow(f.dir, 'verify', { executor }), /independent/);
  }
  writeFileSync(f.contract, '# Changed contract\n');
  assert.throws(() => checkWorkflow(f.dir, 'verify'), /drift|contract/i);
});

test('staged apply rejects incomplete ownership, backwards dependencies and shared concurrent files', (t) => {
  const f = stagedFixture(t);
  for (const [from, to, error] of [
    ['- Preparation: MINI-001', '- Preparation: None', /assign every MINI/],
    ['- Integration: MINI-004', '- Integration: MINI-002, MINI-004', /ownership/],
    ['- Depends on: None', '- Depends on: MINI-002', /cycle|dependency/i],
    ['- Depends on: MINI-001\n## MINI-004', '- Depends on: MINI-002\n## MINI-004', /Cross-unit/],
    [`${f.root}/src/component.tsx`, `${f.root}/src/actions.ts`, /overlap/i],
    [`${f.root}/src/component.tsx`, `${f.root}/src/**`, /overlap/i],
    [`${f.root}/src/component.tsx`, `${f.root}/outside.tsx`, /Writable Paths/],
    ['- Preparation: MINI-001', '- Preparation: MINI-099', /ownership/],
    ['- Preparation: MINI-001', '- Preparation: MINI-001\n- Preparation: None', /Apply Sequence/],
    ['- Command: node --test', '- Command:', /Integrated Validation/],
    ['- Owner: Integration worker', '- Owner:', /Integrated Validation/],
    ['- Preparation: MINI-001', '- Prepare: MINI-001', /Apply Sequence/],
    ['- Integration: MINI-004', '', /Apply Sequence/],
    [`${f.root}/src/actions.ts ; ${f.root}/src/server-tests/**`, `${f.root}/src/actions.ts ; ${f.root}/src/actions.ts`, /overlap/i],
  ]) {
    writeFileSync(f.path, f.plan.replace(from, to));
    assert.throws(() => checkWorkflow(f.dir, 'plan'), error, `${from} -> ${to}`);
  }
});

test('rejects empty staged sections and a sequence without concurrent units', (t) => {
  const f = stagedFixture(t);
  for (const replacement of ['', '- Preparation: None\n- Integration: None']) {
    writeFileSync(f.path, f.plan.replace('- Preparation: MINI-001\n- Integration: MINI-004', replacement));
    assert.throws(() => checkWorkflow(f.dir, 'plan'), /Apply Sequence|assign every MINI/);
  }
  writeFileSync(f.path, f.plan.replace(/- UNIT-UI:[^\n]+\n/, ''));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /at least two/);
});

test('staged candidate requires preparation and integration summaries and all executor identities', (t) => {
  const f = stagedFixture(t);
  f.authorize();
  writeFileSync(f.contract, '# Contract\n');
  f.summaries();
  const options = { executors: ['prep', 'server', 'ui', 'integration'], files: [f.contract] };
  assert.throws(() => recordWorkflow(f.dir, 'candidate', { ...options, executors: ['server', 'ui'] }), /executor/i);
  for (const name of ['apply-preparation.md', 'apply-integration.md']) {
    rmSync(join(f.dir, name));
    assert.throws(() => recordWorkflow(f.dir, 'candidate', options), new RegExp(name));
    f.summaries();
  }
  recordWorkflow(f.dir, 'candidate', options);
  writeFileSync(join(f.dir, 'apply-preparation.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\nChanged');
  assert.throws(() => checkWorkflow(f.dir, 'verify'), /summary changed/);
});

test('optional preparation and integration stages require only the declared summaries', (t) => {
  const f = stagedFixture(t);
  const plan = f.plan.replace('- Preparation: MINI-001', '- Preparation: None')
    .replace('- Integration: MINI-004', '- Integration: None')
    .replace('UNIT-SERVER: MINI-002', 'UNIT-SERVER: MINI-001, MINI-002, MINI-004')
    .replace('- Depends on: MINI-002, MINI-003', '- Depends on: MINI-002')
    .replace('## MINI-003: work\n- Contract: Implement agreed behavior\n- Acceptance: Behavior matches the contract\n- Canonical sources: User request\n- Validation: node --test\n- Depends on: MINI-001', '## MINI-003: work\n- Contract: Implement agreed behavior\n- Acceptance: Behavior matches the contract\n- Canonical sources: User request\n- Validation: node --test\n- Depends on: None');
  writeFileSync(f.path, plan);
  f.authorize();
  writeFileSync(f.contract, '# Contract\n');
  f.summaries();
  rmSync(join(f.dir, 'apply-preparation.md'));
  rmSync(join(f.dir, 'apply-integration.md'));
  recordWorkflow(f.dir, 'candidate', { executors: ['server', 'ui'], files: [f.contract] });
  checkWorkflow(f.dir, 'verify');
});

test('staged apply rejects acyclic backwards preparation and unit dependencies', (t) => {
  const f = stagedFixture(t);
  const independentUI = f.plan.replace('- Depends on: MINI-001\n## MINI-004', '- Depends on: None\n## MINI-004');
  writeFileSync(f.path, independentUI.replace('- Depends on: None', '- Depends on: MINI-003'));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Cross-unit/);
  writeFileSync(f.path, f.plan.replace('- Depends on: MINI-002, MINI-003', '- Depends on: None')
    .replace('- Depends on: MINI-001\n## MINI-003', '- Depends on: MINI-004\n## MINI-003'));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Cross-unit/);
});

test('missing project contracts block candidate capture and read-only inputs block delivery on drift', (t) => {
  const f = stagedFixture(t);
  // Contract is outside Writable Paths, but remains inside Allowed Paths.
  const plan = f.plan.replace(`- Writable Paths:\n  - ${f.root}/src/**`, `- Writable Paths:\n  - ${f.root}/src/actions.ts\n  - ${f.root}/src/server-tests/**\n  - ${f.root}/src/component.tsx`);
  writeFileSync(f.path, plan);
  f.authorize();
  f.summaries();
  const file = join(f.root, 'src/actions.ts');
  writeFileSync(file, 'export const action = () => 1;');
  const options = { executors: ['prep', 'server', 'ui', 'integration'], files: [file] };
  assert.throws(() => recordWorkflow(f.dir, 'candidate', options), /ENOENT/);
  writeFileSync(f.contract, '# Contract\n');
  recordWorkflow(f.dir, 'candidate', options);
  writeFileSync(join(f.dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n'
    + ['001', '002', '003', '004'].map((id) => `| MINI-${id} | integrated behavior assertion | PASS |`).join('\n'));
  recordWorkflow(f.dir, 'verify', { executor: 'reviewer' });
  checkWorkflow(f.dir, 'deliver');
  writeFileSync(f.contract, '# Changed\n');
  assert.throws(() => checkWorkflow(f.dir, 'deliver'), /contract.*drift/i);
});

test('project contracts include unchanged read-only references in continuity and reject unsafe paths', (t) => {
  const f = stagedFixture(t);
  writeFileSync(f.contract, '# Existing contract\n');
  f.authorize();
  f.summaries();
  const file = join(f.root, 'src/actions.ts');
  writeFileSync(file, 'export const action = () => 1;');
  recordWorkflow(f.dir, 'candidate', { executors: ['prep', 'server', 'ui', 'integration'], files: [file] });
  const receipt = JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8'));
  assert.equal(receipt.implementation.contracts[0][0], f.contract);
  writeFileSync(f.contract, '# Drift\n');
  assert.throws(() => checkWorkflow(f.dir, 'verify'), /contract.*drift/i);
  for (const target of [join(f.dir, 'plan.md'), join(f.root, 'outside.md'), `${f.contract}/**`, f.contract + '\n- ' + f.contract]) {
    writeFileSync(f.path, f.plan.replace(`- ${f.contract}\n`, `- ${target}\n`));
    assert.throws(() => checkWorkflow(f.dir, 'plan'), /Project Contracts/);
  }
  writeFileSync(f.path, f.plan);
  rmSync(f.contract);
  symlinkSync(file, f.contract);
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /symlink/i);
});

test('preserves cancellation instead of reporting a validation failure', async (t) => {
  const f = fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => f.run({ change_dir: f.dir, phase: 'plan' }, controller.signal), { name: 'AbortError' });
});

test('accepts standard Markdown formatting and prose test counts in verify.md while still rejecting non-PASS results', async (t) => {
  const f = fixture(t);
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });
  const file = join(f.root, 'src/code.js');
  writeFileSync(file, 'export default 1;');
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001\n');
  recordWorkflow(f.dir, 'candidate', { executors: ['impl-1'], files: [file] });

  // Before verify.md exists, phase verify passes continuity check with verify_artifact_checked=false.
  const preVerify = checkWorkflow(f.dir, 'verify');
  assert.equal(preVerify.verify_artifact_checked, false);

  // Tool output before verify.md exists must tell the verifier to re-run phase="verify" after writing verify.md.
  const checkTool = createWorkflowCheckTool();
  const preToolResult = await checkTool.execute('t-pre', { change_dir: f.dir, phase: 'verify' }, undefined, undefined, { cwd: f.root });
  assert.equal(preToolResult.details.status, 'PASS');
  assert.equal(preToolResult.details.verify_artifact_checked, false);
  assert.match(preToolResult.content[0].text, /verify\.md not yet READY\/validated/);
  assert.match(preToolResult.details.next_action, /re-run workflow_check phase="verify"/i);

  // Snapshot next_action must also instruct running workflow_check phase="verify" after editing verify.md.
  const snapToolResult = await checkTool.execute('t-snap', { change_dir: f.dir, phase: 'snapshot' }, undefined, undefined, { cwd: f.root });
  assert.equal(snapToolResult.details.status, 'PASS');
  assert.match(snapToolResult.details.next_action, /workflow_check phase="verify"/i);

  // Markdown backticks/bold, section-only PASS, and prose mentioning "0 fail, 0 skip" / "fail-closed" must pass.
  const passingVerify = [
    '## Workflow Status',
    '- Status: READY',
    '- Blockers: None',
    '',
    '## Verification Result',
    '**PASS**',
    '',
    '## Evidence Matrix',
    '| MINI | Acceptance Checks | Independent Verification Evidence | Result |',
    '|---|---|---|---|',
    '| `MINI-001` | Verifies fail-closed error path | `npm test` (45 pass, 0 fail, 0 skip; 1 opt-in live skip; pending: none) | `PASS` |',
    '',
  ].join('\n');
  writeFileSync(join(f.dir, 'verify.md'), passingVerify);

  // Ready verify.md is validated during checkWorkflow(verify) and recordWorkflow(verify).
  const postVerify = checkWorkflow(f.dir, 'verify');
  assert.equal(postVerify.verify_artifact_checked, true);
  const postToolResult = await checkTool.execute('t-post', { change_dir: f.dir, phase: 'verify' }, undefined, undefined, { cwd: f.root });
  assert.equal(postToolResult.details.status, 'PASS');
  assert.equal(postToolResult.details.verify_artifact_checked, true);
  assert.match(postToolResult.content[0].text, /verify\.md validated/);

  // Explicit Verification Result: PASS with non-contradictory summary prose and MINI-001: Title cells must pass.
  const proseAndTitledVerify = [
    '## Workflow Status',
    '- Status: READY',
    '- Blockers: None',
    '',
    '## Verification Result',
    '- Verification Result: PASS',
    '',
    'All MINI contracts passed independent verification with 0 fail and 0 skip.',
    '',
    '## Evidence Matrix',
    '| MINI | Acceptance Checks | Independent Verification Evidence | Result |',
    '|---|---|---|---|',
    '| `MINI-001`: Source module result | Verifies return value | `npm test` (12 pass, 0 fail) | PASS |',
    '',
  ].join('\n');
  writeFileSync(join(f.dir, 'verify.md'), proseAndTitledVerify);
  assert.equal(checkWorkflow(f.dir, 'verify').verify_artifact_checked, true);

  writeFileSync(join(f.dir, 'verify.md'), passingVerify);
  recordWorkflow(f.dir, 'verify', { executor: 'verify-1' });
  checkWorkflow(f.dir, 'deliver');

  // Invalid Result cells or contradictory Verification Result must still be rejected by both checkWorkflow(verify) and recordWorkflow(verify).
  for (const [label, mutated, pattern] of [
    ['FAIL result cell', passingVerify.replace('| `PASS` |', '| FAIL |'), /missing passing evidence/],
    ['BLOCKED result cell', passingVerify.replace('| `PASS` |', '| BLOCKED |'), /missing passing evidence/],
    ['SKIP result cell', passingVerify.replace('| `PASS` |', '| SKIP |'), /missing passing evidence/],
    ['mixed PASS/FAIL result cell', passingVerify.replace('| `PASS` |', '| PASS (1 FAIL) |'), /missing passing evidence/],
    ['contradictory Verification Result', passingVerify.replace('**PASS**', 'PASS\nFAIL'), /Verification Result: PASS/],
    ['explicit PASS with contradictory FAIL line', proseAndTitledVerify.replace('All MINI contracts passed independent verification with 0 fail and 0 skip.', 'FAIL'), /Verification Result: PASS/],
    ['explicit PASS with contradictory Result: FAIL line', proseAndTitledVerify.replace('All MINI contracts passed independent verification with 0 fail and 0 skip.', 'Result: FAIL'), /Verification Result: PASS/],
    ['explicit Verification Result: FAIL', passingVerify.replace('**PASS**', 'Verification Result: FAIL'), /Verification Result: PASS/],
    ['missing evidence cell', passingVerify.replace('| Verifies fail-closed error path | `npm test` (45 pass, 0 fail, 0 skip; 1 opt-in live skip; pending: none) |', '| | |'), /missing passing evidence/],
    ['titled MINI cell with missing evidence cell', proseAndTitledVerify.replace('| Verifies return value | `npm test` (12 pass, 0 fail) |', '| | |'), /missing passing evidence/],
    ['multi-MINI combined cell', proseAndTitledVerify.replace('`MINI-001`: Source module result', 'MINI-001 & MINI-002'), /one passing evidence row/],
  ]) {
    writeFileSync(join(f.dir, 'verify.md'), mutated);
    assert.throws(() => checkWorkflow(f.dir, 'verify'), pattern, `checkWorkflow(verify) should reject ${label}`);
    assert.throws(() => recordWorkflow(f.dir, 'verify', { executor: 'verify-2' }), pattern, `recordWorkflow(verify) should reject ${label}`);
  }

  // A prior BLOCKED verify.md must NOT block pre-verify continuity checks when launching a fresh verifier.
  writeFileSync(join(f.dir, 'verify.md'), '## Workflow Status\n- Status: BLOCKED\n- Blockers: Prior failure\n\n## Verification Result\nFAIL\n');
  assert.equal(checkWorkflow(f.dir, 'verify').verify_artifact_checked, false);
});

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

test('MINI-001: snapshot computes canonical read-only continuity records and detects deliverable, deletion, contract, and apply drift', (t) => {
  const f = fixture(t);
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });
  const fileA = join(f.root, 'src/code.js');
  const fileDeleted = join(f.root, 'src/removed.js');
  writeFileSync(fileA, 'export const a = 1;\n');
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001\n');
  recordWorkflow(f.dir, 'candidate', { executors: ['impl-1'], files: [fileA, fileDeleted] });

  const flowBefore = readFileSync(join(f.dir, 'flow.json'), 'utf8');
  const filesBefore = readdirSync(f.dir);
  const snap = checkWorkflow(f.dir, 'snapshot');
  assert.equal(snap.continuity_status, 'MATCH');
  assert.equal(snap.contracts_status, 'NONE');
  assert.deepEqual(snap.drift, []);
  const expectedRecords = [
    [fileA, 'present', sha256('export const a = 1;\n')],
    [fileDeleted, 'absent', ''],
  ].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  assert.deepEqual(snap.records, expectedRecords);
  assert.deepEqual(snap.snapshot_records, expectedRecords);
  assert.equal(snap.candidate_sha256, sha256(JSON.stringify(expectedRecords)));
  assert.equal(snap.snapshot_sha256, snap.candidate_sha256);
  // Strictly read-only
  assert.equal(readFileSync(join(f.dir, 'flow.json'), 'utf8'), flowBefore);
  assert.deepEqual(readdirSync(f.dir), filesBefore);
  // CLI parity on MATCH
  assert.equal(cliMain(['check', f.dir, '--phase', 'snapshot']), 0);

  // Deliverable modification -> DRIFT
  writeFileSync(fileA, 'export const a = 2;\n');
  const modDrift = checkWorkflow(f.dir, 'snapshot');
  assert.equal(modDrift.continuity_status, 'DRIFT');
  assert.ok(modDrift.drift.some((d) => d.kind === 'deliverable' && d.path === fileA));
  assert.equal(cliMain(['check', f.dir, '--phase', 'snapshot']), 1);

  // Restore fileA, recreate deleted deliverable -> DRIFT
  writeFileSync(fileA, 'export const a = 1;\n');
  writeFileSync(fileDeleted, 'recreated\n');
  const recDrift = checkWorkflow(f.dir, 'snapshot');
  assert.equal(recDrift.continuity_status, 'DRIFT');
  assert.ok(recDrift.drift.some((d) => d.kind === 'deliverable' && d.path === fileDeleted && d.expected_state === 'absent' && d.actual_state === 'present'));
  rmSync(fileDeleted);

  // Edit apply.md -> DRIFT
  const origApply = readFileSync(join(f.dir, 'apply.md'), 'utf8');
  writeFileSync(join(f.dir, 'apply.md'), origApply + '\nEdited after candidate\n');
  const applyDrift = checkWorkflow(f.dir, 'snapshot');
  assert.equal(applyDrift.continuity_status, 'DRIFT');
  assert.ok(applyDrift.drift.some((d) => d.kind === 'apply' && d.name === 'apply.md'));
  writeFileSync(join(f.dir, 'apply.md'), origApply);

  // Unexpected symlink fails closed
  rmSync(fileA);
  symlinkSync(join(f.dir, 'plan.md'), fileA);
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /symlink/i);
});

test('MINI-001: snapshot merges deduplicated read-only Project Contracts and handles 85+ files with UTF-16 sort order', (t) => {
  const f = stagedFixture(t);
  // Contract outside Writable Paths (read-only input), inside Allowed Paths
  const plan = f.plan.replace(
    `- Writable Paths:\n  - ${f.root}/src/**`,
    `- Writable Paths:\n  - ${f.root}/src/actions.ts\n  - ${f.root}/src/server-tests/**\n  - ${f.root}/src/component.tsx`,
  );
  writeFileSync(f.path, plan);
  writeFileSync(f.contract, '# Read-only contract\n');
  f.authorize();
  f.summaries();

  mkdirSync(join(f.root, 'src/server-tests'), { recursive: true });
  const files = [join(f.root, 'src/actions.ts'), join(f.root, 'src/component.tsx')];
  writeFileSync(files[0], 'export const action = 1;\n');
  writeFileSync(files[1], 'export const ui = 1;\n');
  // Add 83 files including uppercase and lowercase names to verify UTF-16 code-unit sort ('Z' < 'a')
  for (let i = 0; i < 83; i++) {
    const prefix = i % 2 === 0 ? 'Z' : 'a';
    const filePath = join(f.root, `src/server-tests/${prefix}-file-${String(i).padStart(3, '0')}.test.js`);
    writeFileSync(filePath, `export const id = ${i};\n`);
    files.push(filePath);
  }
  recordWorkflow(f.dir, 'candidate', { executors: ['prep', 'server', 'ui', 'integration'], files });

  const snap = checkWorkflow(f.dir, 'snapshot');
  assert.equal(snap.continuity_status, 'MATCH');
  assert.equal(snap.contracts_status, 'MATCH');
  assert.equal(snap.records.length, 85);
  assert.equal(snap.contracts.length, 1);
  assert.equal(snap.snapshot_records.length, 86);
  // Verify exact UTF-16 code-unit ordering and aggregate digest
  const expectedUnion = [...snap.records, ...snap.contracts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  assert.deepEqual(snap.snapshot_records, expectedUnion);
  assert.equal(snap.snapshot_sha256, sha256(JSON.stringify(expectedUnion)));

  // Mutating read-only Project Contract -> DRIFT
  writeFileSync(f.contract, '# Mutated contract\n');
  const contractDrift = checkWorkflow(f.dir, 'snapshot');
  assert.equal(contractDrift.continuity_status, 'DRIFT');
  assert.equal(contractDrift.contracts_status, 'DRIFT');
  assert.ok(contractDrift.drift.some((d) => d.kind === 'contract' && d.path === f.contract));

  // Deleting read-only Project Contract -> DRIFT
  rmSync(f.contract);
  const deletedContractDrift = checkWorkflow(f.dir, 'snapshot');
  assert.equal(deletedContractDrift.continuity_status, 'DRIFT');
  assert.equal(deletedContractDrift.contracts_status, 'DRIFT');
  assert.ok(deletedContractDrift.drift.some((d) => d.kind === 'contract' && d.path === f.contract && d.actual_state === 'absent'));
});

test('MINI-001: snapshot fails closed on missing candidate, malformed records, non-file deliverables, or paths outside Writable Paths', (t) => {
  const f = fixture(t);
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /Missing flow.json/);
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /Missing candidate/);

  const flowPath = join(f.dir, 'flow.json');
  const baseReceipt = JSON.parse(readFileSync(flowPath, 'utf8'));
  // Malformed record
  writeFileSync(flowPath, JSON.stringify({ ...baseReceipt, implementation: { executors: ['impl'], records: [[join(f.root, 'src/a.js'), 'present', 'not-a-sha']], sha256: '0'.repeat(64), apply: [] } }));
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /Invalid candidate records/);
  // Path outside Writable Paths
  const outside = join(f.root, 'outside.js');
  writeFileSync(outside, 'x');
  writeFileSync(flowPath, JSON.stringify({ ...baseReceipt, implementation: { executors: ['impl'], records: [[outside, 'present', sha256('x')]], sha256: '0'.repeat(64), apply: [] } }));
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /Writable Paths/);
  // Directory instead of regular file
  const dirDeliverable = join(f.root, 'src/subdir');
  mkdirSync(dirDeliverable);
  writeFileSync(flowPath, JSON.stringify({ ...baseReceipt, implementation: { executors: ['impl'], records: [[dirDeliverable, 'present', sha256('x')]], sha256: '0'.repeat(64), apply: [] } }));
  assert.throws(() => checkWorkflow(f.dir, 'snapshot'), /not a regular file/);
});

test('MINI-002: baseline stores metadata only, excludes secrets/git/node_modules, preserves baselines across writes, and surface hands off exact candidate_files', (t) => {
  const f = fixture(t);
  const planPath = join(f.dir, 'plan.md');
  // Broaden Allowed Paths to root/** while keeping Writable Paths at src/** so out-of-surface edits are detectable
  writeFileSync(planPath, readFileSync(planPath, 'utf8').replace(`- Allowed Paths:\n  - ${f.root}/src/**`, `- Allowed Paths:\n  - ${f.root}/**`));
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });

  const keepDirty = join(f.root, 'src/preexisting-dirty.js');
  const toModify = join(f.root, 'src/modify-me.js');
  const toDelete = join(f.root, 'src/delete-me.js');
  const preLink = join(f.root, 'src/preexisting-link.js');
  writeFileSync(keepDirty, 'export const secretMarker = "RAW_CONTENT_MUST_NOT_BE_IN_FLOW_JSON";\n');
  writeFileSync(toModify, 'export const v = 1;\n');
  writeFileSync(toDelete, 'export const gone = true;\n');
  symlinkSync(keepDirty, preLink);

  // Excluded trees and secret files
  mkdirSync(join(f.root, '.git'), { recursive: true });
  writeFileSync(join(f.root, '.git/HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(f.root, 'node_modules/pkg'), { recursive: true });
  writeFileSync(join(f.root, 'node_modules/pkg/index.js'), 'module.exports = 1;\n');
  for (const secretName of ['.env', '.env.local', '.env.production.local', 'tls.pem', 'server.key', 'id_rsa', 'id_ed25519']) {
    writeFileSync(join(f.root, 'src', secretName), `SUPER_SECRET_VALUE_${secretName}`);
  }

  const base1 = recordWorkflow(f.dir, 'baseline', { label: 'pre-apply' });
  assert.equal(base1.baseline_id, 'baseline-1');
  assert.equal(base1.baseline_label, 'pre-apply');
  assert.equal(base1.file_count, 4);

  const flowRaw = readFileSync(join(f.dir, 'flow.json'), 'utf8');
  assert.doesNotMatch(flowRaw, /RAW_CONTENT_MUST_NOT_BE_IN_FLOW_JSON/);
  assert.doesNotMatch(flowRaw, /SUPER_SECRET_VALUE/);
  for (const secretName of ['.env', 'tls.pem', 'server.key', 'id_rsa', 'id_ed25519', '.git', 'node_modules']) {
    assert.ok(!flowRaw.includes(secretName), `flow.json must exclude ${secretName}`);
  }

  // Perform apply mutations (create, modify, delete) while leaving pre-existing file & symlink untouched
  const created = join(f.root, 'src/created.js');
  writeFileSync(created, 'export const added = 42;\n');
  writeFileSync(toModify, 'export const v = 2;\n');
  rmSync(toDelete);

  const surface = checkWorkflow(f.dir, 'surface');
  assert.equal(surface.surface_status, 'CLEAN');
  assert.equal(surface.baseline_id, 'baseline-1');
  assert.equal(surface.contracts_status, 'NONE');
  assert.deepEqual(surface.violations, []);
  assert.deepEqual(surface.created, [created]);
  assert.deepEqual(surface.modified, [toModify]);
  assert.deepEqual(surface.deleted, [toDelete]);
  assert.deepEqual(surface.by_owner['Writable Paths'], {
    created: [created],
    modified: [toModify],
    deleted: [toDelete],
  });
  const expectedCandidate = [created, toDelete, toModify].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(surface.candidate_files, expectedCandidate);

  // Capture a second labeled baseline and verify selection by label and id
  const base2 = recordWorkflow(f.dir, 'baseline', { label: 'post-apply' });
  assert.equal(base2.baseline_id, 'baseline-2');
  const cleanAfterBase2 = checkWorkflow(f.dir, 'surface', { baseline_id: 'post-apply' });
  assert.equal(cleanAfterBase2.baseline_id, 'baseline-2');
  assert.deepEqual(cleanAfterBase2.candidate_files, []);
  const diffFromBase1 = checkWorkflow(f.dir, 'surface', { baseline_id: 'pre-apply' });
  assert.equal(diffFromBase1.baseline_id, 'baseline-1');
  assert.deepEqual(diffFromBase1.candidate_files, expectedCandidate);

  // Direct surface -> candidate handoff & preservation of baselines across candidate/verify writes
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001\n');
  recordWorkflow(f.dir, 'candidate', { executors: ['impl-1'], files: diffFromBase1.candidate_files });
  writeFileSync(join(f.dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n| MINI-001 | tests | PASS |\n');
  recordWorkflow(f.dir, 'verify', { executor: 'verify-1' });
  const finalReceipt = JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8'));
  assert.equal(finalReceipt.baselines.length, 2);
  assert.equal(cliMain(['check', f.dir, '--phase', 'surface', '--baseline-id', 'pre-apply']), 0);
});

test('MINI-002: surface detects out-of-surface edits, unexpected new/modified symlinks, missing/stale baselines, and CLI violations', (t) => {
  const f = fixture(t);
  const planPath = join(f.dir, 'plan.md');
  writeFileSync(planPath, readFileSync(planPath, 'utf8').replace(`- Allowed Paths:\n  - ${f.root}/src/**`, `- Allowed Paths:\n  - ${f.root}/**`));
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });

  // Missing baseline fails closed
  assert.throws(() => checkWorkflow(f.dir, 'surface'), /Missing baseline/i);

  const preLink = join(f.root, 'src/prelink.js');
  const code = join(f.root, 'src/code.js');
  writeFileSync(code, 'export const x = 1;\n');
  symlinkSync(code, preLink);
  assert.equal(cliMain(['baseline', f.dir, '--label', 'cli-base']), 0);

  // Out-of-surface edit + new symlink + modified symlink target
  const outFile = join(f.root, 'outside.js');
  writeFileSync(outFile, 'bad\n');
  const newLink = join(f.root, 'src/newlink.js');
  symlinkSync(code, newLink);
  rmSync(preLink);
  symlinkSync(outFile, preLink);

  const surface = checkWorkflow(f.dir, 'surface', { baseline_id: 'cli-base' });
  assert.equal(surface.surface_status, 'VIOLATIONS');
  assert.ok(surface.violations.some((v) => v.type === 'out_of_surface' && v.path === outFile));
  assert.ok(surface.violations.some((v) => v.type === 'unexpected_symlink' && v.path === newLink));
  assert.ok(surface.violations.some((v) => v.type === 'unexpected_symlink' && v.path === preLink));
  assert.ok(!surface.candidate_files.includes(outFile));
  assert.ok(!surface.candidate_files.includes(newLink));
  assert.ok(!surface.candidate_files.includes(preLink));
  assert.equal(cliMain(['check', f.dir, '--phase', 'surface', '--baseline-id', 'cli-base']), 1);

  // Unknown baseline_id fails closed
  assert.throws(() => checkWorkflow(f.dir, 'surface', { baseline_id: 'does-not-exist' }), /Unknown baseline/i);

  // Stale baseline (plan changed after baseline, even if re-authorized with same baseline record) fails closed
  const receipt = JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8'));
  receipt.baselines[0].plan_sha256 = '0'.repeat(64);
  writeFileSync(join(f.dir, 'flow.json'), JSON.stringify(receipt, null, 2));
  assert.throws(() => checkWorkflow(f.dir, 'surface'), /Stale baseline/i);
});

test('MINI-002: surface attributes legacy Parallel Units, staged Apply Sequence, unassigned writable edits, and read-only Project Contract drift', (t) => {
  // Part A: Staged Apply Sequence with read-only Project Contract
  const f = stagedFixture(t);
  const plan = f.plan.replace(
    `- Writable Paths:\n  - ${f.root}/src/**`,
    `- Writable Paths:\n  - ${f.root}/src/actions.ts\n  - ${f.root}/src/server-tests/**\n  - ${f.root}/src/component.tsx\n  - ${f.root}/src/shared.ts`,
  );
  writeFileSync(f.path, plan);
  writeFileSync(f.contract, '# Read-only contract\n');
  f.authorize();
  recordWorkflow(f.dir, 'baseline', { label: 'staged-base' });

  writeFileSync(join(f.root, 'src/actions.ts'), 'export const a = 1;\n');
  writeFileSync(join(f.root, 'src/component.tsx'), 'export const C = () => null;\n');
  writeFileSync(join(f.root, 'src/shared.ts'), 'export const shared = 1;\n');

  const clean = checkWorkflow(f.dir, 'surface');
  assert.equal(clean.surface_status, 'CLEAN');
  assert.equal(clean.contracts_status, 'MATCH');
  assert.deepEqual(clean.by_owner['UNIT-SERVER'].created, [join(f.root, 'src/actions.ts')]);
  assert.deepEqual(clean.by_owner['UNIT-UI'].created, [join(f.root, 'src/component.tsx')]);
  assert.deepEqual(clean.by_owner['Preparation/Integration'].created, [join(f.root, 'src/shared.ts')]);

  // Mutate read-only Project Contract -> project_contract_drift violation
  writeFileSync(f.contract, '# Unauthorized edit\n');
  const drifted = checkWorkflow(f.dir, 'surface');
  assert.equal(drifted.surface_status, 'VIOLATIONS');
  assert.equal(drifted.contracts_status, 'DRIFT');
  assert.ok(drifted.violations.some((v) => v.type === 'project_contract_drift' && v.path === f.contract));

  // Part B: Legacy Parallel Units (no Preparation/Integration) flags unassigned writable edits
  const f2 = fixture(t);
  const planPath2 = join(f2.dir, 'plan.md');
  mkdirSync(join(f2.root, 'src/unit-a'), { recursive: true });
  mkdirSync(join(f2.root, 'src/unit-b'), { recursive: true });
  const basePlan2 = readFileSync(planPath2, 'utf8');
  writeFileSync(
    planPath2,
    basePlan2.replace(
      '## Risks & Constraints',
      `## MINI-002: second\n- Contract: Second\n- Acceptance: Works\n- Canonical sources: User\n- Validation: node --test\n- Depends on: None\n\n## Parallel Units\n- UNIT-A: MINI-001 | Writable: ${f2.root}/src/unit-a/**\n- UNIT-B: MINI-002 | Writable: ${f2.root}/src/unit-b/**\n\n## Risks & Constraints`,
    ),
  );
  const p2 = checkWorkflow(f2.dir, 'plan');
  recordWorkflow(f2.dir, 'authorize', { author: 'j0k3r', reference: 'ok', plan_sha256: p2.plan_sha256 });
  recordWorkflow(f2.dir, 'baseline', {});
  writeFileSync(join(f2.root, 'src/unit-a/a.js'), 'export const a = 1;\n');
  writeFileSync(join(f2.root, 'src/unassigned.js'), 'export const stray = 1;\n');
  const s2 = checkWorkflow(f2.dir, 'surface');
  assert.equal(s2.surface_status, 'VIOLATIONS');
  assert.deepEqual(s2.by_owner['UNIT-A'].created, [join(f2.root, 'src/unit-a/a.js')]);
  assert.ok(s2.violations.some((v) => v.type === 'unassigned_writable' && v.path === join(f2.root, 'src/unassigned.js')));

  // Baseline file-count safety cap fails closed with actionable error
  writeFileSync(join(f2.root, 'src/unit-b/b.js'), 'export const b = 2;\n');
  assert.throws(() => recordWorkflow(f2.dir, 'baseline', {}, { maxBaselineFiles: 2 }), /safety cap/i);
});

function initGitRepoWithCommit(root, filesToAdd = ['src/code.js']) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('add', '--', ...filesToAdd);
  git('commit', '-q', '-m', 'fixture commit');
  return git('rev-parse', 'HEAD').trim();
}

function verifiedArchiveFixture(t, slug = 'demo-change', { git = true, verify = true, withContract = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pi-workflow-archive-'));
  const dir = join(root, 'openspec', 'changes', slug);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const contract = readFileSync(new URL('../../../skills/subagent-artifact-contracts/SKILL.md', import.meta.url), 'utf8');
  const template = contract.split('### `plan.md`')[1].split('### `apply.md`')[0].match(/```markdown\n([\s\S]*?)\n```/)[1];
  let planText = template.replaceAll('/absolute/workspace/root', root);
  let contractPath = null;
  if (withContract) {
    contractPath = join(root, 'docs', 'contract.md');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(contractPath, '# Pinned Contract\n');
    planText = planText
      .replace(`- Allowed Paths:\n  - ${root}/src/**`, `- Allowed Paths:\n  - ${root}/src/**\n  - ${root}/docs/**`)
      .replace('## Risks & Constraints', `## Project Contracts\n- ${contractPath}\n\n## Risks & Constraints`);
  }
  writeFileSync(join(dir, 'plan.md'), planText);
  writeFileSync(join(dir, 'discovery.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n### EVID-001: Fact\n- Fact: Verified\n');
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'evidence/note.txt'), 'preserved evidence\n');
  const file = join(root, 'src/code.js');
  writeFileSync(file, 'export const one = 1;\n');
  const plan = checkWorkflow(dir, 'plan');
  recordWorkflow(dir, 'authorize', { author: 'j0k3r', reference: 'user:apply-ok', plan_sha256: plan.plan_sha256 });
  writeFileSync(join(dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001\n');
  recordWorkflow(dir, 'candidate', { executors: ['impl-session'], files: [file] });
  if (verify) {
    writeFileSync(join(dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n| MINI-001 | node --test | PASS |\n');
    recordWorkflow(dir, 'verify', { executor: 'verify-session' });
  }
  const commitSha = git ? initGitRepoWithCommit(root, ['src/code.js']) : null;
  const receipt = JSON.parse(readFileSync(join(dir, 'flow.json'), 'utf8'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, dir, file, slug, commitSha, planSha: plan.plan_sha256, receipt, contractPath };
}

test('MINI-004: archive verifies Git commit and archive_id, deletes openspec/changes/<slug> with zero openspec/archive created, and supports CLI parity', (t) => {
  const f = verifiedArchiveFixture(t);
  const shortUpperCommit = f.commitSha.slice(0, 10).toUpperCase();
  const archived = recordWorkflow(f.dir, 'archive', {
    author: 'j0k3r',
    reference: 'user:archive-approved',
    commit: shortUpperCommit,
    archive_id: 42,
  });
  assert.equal(archived.contract_count, 1);
  assert.equal(archived.plan_sha256, f.planSha);
  assert.equal(archived.slug, f.slug);
  assert.equal(archived.source, f.dir);
  assert.equal(archived.deleted, true);
  assert.equal(archived.commit_sha, f.commitSha);
  assert.match(archived.commit_sha, /^[0-9a-f]{40}$/);
  assert.equal(archived.archive_id, 42);
  assert.ok(archived.archived_files >= 5);
  assert.equal(archived.candidate_sha256, f.receipt.implementation.sha256);
  assert.equal(archived.artifact_sha256, f.receipt.verification.artifact_sha256);
  assert.equal(archived.destination, undefined);
  assert.throws(() => readdirSync(f.dir), /ENOENT/);
  assert.throws(() => readdirSync(join(f.root, 'openspec', 'archive')), /ENOENT/);

  // CLI archive parity with --commit and --archive-id
  const f2 = verifiedArchiveFixture(t, 'cli-archive-demo');
  assert.equal(
    cliMain(['archive', f2.dir, '--author', 'j0k3r', '--reference', 'cli:archive-ok', '--commit', f2.commitSha.slice(0, 7), '--archive-id', '99']),
    0,
  );
  assert.throws(() => readdirSync(f2.dir), /ENOENT/);
  assert.throws(() => readdirSync(join(f2.root, 'openspec', 'archive')), /ENOENT/);
});

test('MINI-004: archive fails closed without mutating source on invalid commit, non-Git root, invalid archive_id, legacy date, failing deliver, drift, symlink, or rmSync failure', (t) => {
  const f = verifiedArchiveFixture(t);
  const assertIntact = (fixtureObj = f) => {
    assert.ok(readdirSync(fixtureObj.dir).includes('plan.md'), 'change_dir must remain intact');
    assert.equal(readFileSync(join(fixtureObj.dir, 'evidence/note.txt'), 'utf8'), 'preserved evidence\n');
    assert.throws(() => readdirSync(join(fixtureObj.root, 'openspec', 'archive')), /ENOENT/);
  };

  // Missing or whitespace-only author/reference (including Unicode whitespace)
  for (const bad of [
    { author: '', reference: 'ref' },
    { author: '   ', reference: 'ref' },
    { author: '\u00A0', reference: 'ref' },
    { author: 'j0k3r', reference: '' },
    { author: 'j0k3r', reference: '   ' },
    { author: 'j0k3r', reference: '\u00A0' },
  ]) {
    assert.throws(
      () => recordWorkflow(f.dir, 'archive', { ...bad, commit: f.commitSha, archive_id: 1 }),
      /author|reference/i,
    );
    assertIntact();
  }

  // Missing, malformed, flag-like, NUL, non-existent, or non-commit Git object
  const treeSha = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: f.root, encoding: 'utf8' }).trim();
  for (const badCommit of [
    undefined,
    null,
    '',
    '   ',
    '\u00A0',
    'abc123',
    'g'.repeat(40),
    'a'.repeat(41),
    '--all',
    '-n',
    '--verify',
    `${f.commitSha}\0`,
    'deadbeef1234',
    treeSha,
    1234567,
  ]) {
    assert.throws(
      () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: badCommit, archive_id: 1 }),
      /commit|git/i,
      `commit ${String(badCommit)} should be rejected`,
    );
    assertIntact();
  }

  // Non-Git plan.root fails closed
  const nonGit = verifiedArchiveFixture(t, 'non-git-demo', { git: false });
  assert.throws(
    () => recordWorkflow(nonGit.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: 'a'.repeat(40), archive_id: 1 }),
    /git|commit|repository/i,
  );
  assertIntact(nonGit);

  // Missing or invalid archive_id
  for (const badId of [undefined, null, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', '42', true, {}]) {
    assert.throws(
      () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: badId }),
      /archive_id|archive id|integer/i,
      `archive_id ${String(badId)} should be rejected`,
    );
    assertIntact();
  }

  // CLI rejects missing/invalid --commit, missing/invalid --archive-id, and legacy --date
  for (const cliArgs of [
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--archive-id', '1'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', '--all', '--archive-id', '1'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', 'deadbeef1234', '--archive-id', '1'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', '0'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', '-1'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', '1.5'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', '01'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', 'abc'],
    ['archive', f.dir, '--author', 'j0k3r', '--reference', 'ok', '--commit', f.commitSha, '--archive-id', '1', '--date', '2026-11-25'],
  ]) {
    const exitCode = cliMain(cliArgs);
    assert.ok(exitCode === 1 || exitCode === 2, `CLI should reject with exit code 1 or 2 (got ${exitCode}): ${cliArgs.join(' ')}`);
    assertIntact();
  }

  // Non-openspec/changes/<slug> source path
  const wrongLoc = fixture(t);
  const wp = checkWorkflow(wrongLoc.dir, 'plan');
  recordWorkflow(wrongLoc.dir, 'authorize', { author: 'j0k3r', reference: 'ok', plan_sha256: wp.plan_sha256 });
  const wf = join(wrongLoc.root, 'src/code.js');
  writeFileSync(wf, 'export default 1;');
  writeFileSync(join(wrongLoc.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n');
  recordWorkflow(wrongLoc.dir, 'candidate', { executors: ['impl'], files: [wf] });
  writeFileSync(join(wrongLoc.dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n| MINI-001 | ok | PASS |\n');
  recordWorkflow(wrongLoc.dir, 'verify', { executor: 'rev' });
  const wrongCommit = initGitRepoWithCommit(wrongLoc.root, ['src/code.js']);
  assert.throws(
    () => recordWorkflow(wrongLoc.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: wrongCommit, archive_id: 1 }),
    /openspec\/changes/i,
  );
  assert.ok(readdirSync(wrongLoc.dir).includes('plan.md'));

  // Failing deliver (unverified change) blocks without mutating source
  const unverified = verifiedArchiveFixture(t, 'unverified-demo', { verify: false });
  assert.throws(
    () => recordWorkflow(unverified.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: unverified.commitSha, archive_id: 1 }),
    /verify|deliver|Missing/i,
  );
  assertIntact(unverified);

  // Drifted candidate blocks archive without mutating source
  writeFileSync(f.file, 'export const one = 2;\n');
  assert.throws(
    () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1 }),
    /drift|changed/i,
  );
  assertIntact();
  writeFileSync(f.file, 'export const one = 1;\n');

  // Contract DRIFT blocks archive without mutating source
  const withContract = verifiedArchiveFixture(t, 'contract-drift-demo', { withContract: true });
  writeFileSync(withContract.contractPath, '# Mutated Contract\n');
  assert.throws(
    () => recordWorkflow(withContract.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: withContract.commitSha, archive_id: 1 }),
    /drift|contract/i,
  );
  assertIntact(withContract);

  // Unexpected symlink inside source dir
  const badLink = join(f.dir, 'evil-link');
  symlinkSync(f.file, badLink);
  assert.throws(
    () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1 }),
    /symlink/i,
  );
  rmSync(badLink);
  assertIntact();

  // Failing rmSync hook throwing an error fails closed and leaves dir untouched
  assert.throws(
    () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1 }, {
      rmSync: () => {
        throw new Error('simulated rmSync EACCES');
      },
    }),
    /simulated rmSync EACCES/i,
  );
  assertIntact();

  // No-op rmSync hook leaving dir present fails post-delete ENOENT verification
  assert.throws(
    () => recordWorkflow(f.dir, 'archive', { author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1 }, {
      rmSync: () => {},
    }),
    /delete|still exists|ENOENT|remove/i,
  );
  assertIntact();
});

test('MINI-004: workflow_check snapshot and surface losslessly paginate 90+ files and return BLOCKED on DRIFT/violations with full report', async (t) => {
  const f = fixture(t);
  const queued = [];
  const record = createWorkflowRecordTool(async (path, callback) => { queued.push(path); return callback(); });
  const runRecord = (params, signal) => record.execute('rec', { change_dir: f.dir, ...params }, signal, undefined, { cwd: f.root });

  const planRes = await f.run({ change_dir: f.dir, phase: 'plan' });
  await runRecord({ action: 'authorize', author: 'j0k3r', reference: 'user:ok', plan_sha256: planRes.details.plan_sha256 });
  const baseRes = await runRecord({ action: 'baseline', label: 'bulk-90' });
  assert.equal(baseRes.isError, false);
  assert.equal(baseRes.details.baseline_id, 'baseline-1');
  assert.equal(baseRes.details.file_count, 0);

  // Create 90 files inside Writable Paths
  const created = [];
  for (let i = 0; i < 90; i++) {
    const filePath = join(f.root, `src/module-${String(i).padStart(3, '0')}.js`);
    writeFileSync(filePath, `export const index = ${i};\n`);
    created.push(filePath);
  }

  // Page through workflow_check phase="surface"
  let surfaceOffset = 0;
  let surfaceFull = '';
  let surfacePages = 0;
  let lastSurfaceDetails;
  for (;;) {
    const res = await f.run({ change_dir: f.dir, phase: 'surface', baseline_id: 'bulk-90', diagnostic_offset: surfaceOffset });
    assert.equal(res.isError, false);
    assert.equal(res.details.status, 'PASS');
    const pageText = res.content[0].text.split('\nDiagnostic range ')[0];
    assert.ok(pageText.length <= 4000);
    assert.ok(pageText.split('\n').length <= 101);
    surfaceFull += pageText;
    surfacePages++;
    lastSurfaceDetails = res.details;
    if (res.details.next_offset === undefined) {
      assert.equal(surfaceFull.length, res.details.diagnostic_total);
      break;
    }
    surfaceOffset = res.details.next_offset;
  }
  assert.ok(surfacePages >= 2, '90 files should span multiple diagnostic pages');
  const candidateJsonBlock = surfaceFull.split('Candidate Files JSON:\n')[1];
  const parsedCandidateFiles = JSON.parse(candidateJsonBlock);
  assert.equal(parsedCandidateFiles.length, 90);
  assert.deepEqual(parsedCandidateFiles, created.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.deepEqual(lastSurfaceDetails.candidate_files, parsedCandidateFiles);

  // Capture candidate from surface output and page through workflow_check phase="snapshot"
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Implementation Summary\nMINI-001\n');
  const candRes = await runRecord({ action: 'candidate', executors: ['impl-bulk'], files: parsedCandidateFiles });
  assert.equal(candRes.isError, false);

  let snapOffset = 0;
  let snapFull = '';
  let snapPages = 0;
  let lastSnapDetails;
  for (;;) {
    const res = await f.run({ change_dir: f.dir, phase: 'snapshot', diagnostic_offset: snapOffset });
    assert.equal(res.isError, false);
    assert.equal(res.details.status, 'PASS');
    assert.equal(res.details.continuity_status, 'MATCH');
    const pageText = res.content[0].text.split('\nDiagnostic range ')[0];
    assert.ok(pageText.length <= 4000);
    assert.ok(pageText.split('\n').length <= 101);
    snapFull += pageText;
    snapPages++;
    lastSnapDetails = res.details;
    if (res.details.next_offset === undefined) {
      assert.equal(snapFull.length, res.details.diagnostic_total);
      break;
    }
    snapOffset = res.details.next_offset;
  }
  assert.ok(snapPages >= 3, '90 snapshot records should span multiple diagnostic pages');
  const recordsJsonBlock = snapFull.split('Snapshot Records JSON:\n')[1];
  const parsedRecords = JSON.parse(recordsJsonBlock);
  assert.equal(parsedRecords.length, 90);
  assert.equal(sha256(JSON.stringify(parsedRecords)), lastSnapDetails.snapshot_sha256);

  // Induce DRIFT -> snapshot returns status BLOCKED (isError: true) WITH complete paged report
  writeFileSync(created[0], 'export const mutated = true;\n');
  const driftRes = await f.run({ change_dir: f.dir, phase: 'snapshot' });
  assert.equal(driftRes.isError, true);
  assert.equal(driftRes.details.status, 'BLOCKED');
  assert.equal(driftRes.details.continuity_status, 'DRIFT');
  assert.equal(driftRes.details.drift_count, 1);
  assert.match(driftRes.content[0].text, /Continuity: DRIFT/);
  assert.match(driftRes.content[0].text, /Drift Details:/);

  // Induce unexpected symlink -> surface returns status BLOCKED (isError: true) WITH violation report
  symlinkSync(created[0], join(f.root, 'src/bad-link.js'));
  const violRes = await f.run({ change_dir: f.dir, phase: 'surface' });
  assert.equal(violRes.isError, true);
  assert.equal(violRes.details.status, 'BLOCKED');
  assert.equal(violRes.details.surface_status, 'VIOLATIONS');
  assert.equal(violRes.details.violation_count, 1);
  assert.match(violRes.content[0].text, /unexpected_symlink/);
  assert.ok(queued.every((p) => p === join(f.dir, 'flow.json')));
});

test('MINI-004: strict parameter validation, destructiveHint, and AbortSignal enforcement on workflow_check and workflow_record archive operations', async (t) => {
  const f = verifiedArchiveFixture(t, 'tool-strict-check');
  const checkTool = createWorkflowCheckTool();
  const recordTool = createWorkflowRecordTool(async (_path, callback) => callback());
  const runCheck = (params, signal) => checkTool.execute('c', { change_dir: f.dir, ...params }, signal, undefined, { cwd: f.root });
  const runRecord = (params, signal) => recordTool.execute('r', { change_dir: f.dir, ...params }, signal, undefined, { cwd: f.root });

  // workflow_record marks destructiveHint: true because archive deletes openspec/changes/<slug>
  assert.equal(recordTool.annotations?.destructiveHint, true);

  // baseline_id only allowed for phase="surface"
  await assert.rejects(() => runCheck({ phase: 'plan', baseline_id: 'baseline-1' }), /Invalid workflow_check/);
  await assert.rejects(() => runCheck({ phase: 'snapshot', baseline_id: 'baseline-1' }), /Invalid workflow_check/);
  await assert.rejects(() => runCheck({ phase: 'surface', baseline_id: '   ' }), /Invalid workflow_check/);

  // Strict allowlists on baseline and archive (commit & archive_id required; legacy date & unknown fields rejected)
  await assert.rejects(() => runRecord({ action: 'baseline', author: 'j0k3r' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'baseline', label: '   ' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', archive_id: 1 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1, date: '2026-11-25' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1, label: 'nope' }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: '--all', archive_id: 1 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: 'abc123', archive_id: 1 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: '   ', archive_id: 1 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 0 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: -5 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1.5 }), /Invalid workflow_record/);
  await assert.rejects(() => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: '1' }), /Invalid workflow_record/);

  // Non-existent Git commit blocks cleanly via workflow_record without deleting dir
  const missingCommitRes = await runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: 'deadbeef1234', archive_id: 1 });
  assert.equal(missingCommitRes.isError, true);
  assert.equal(missingCommitRes.details.status, 'BLOCKED');
  assert.ok(readdirSync(f.dir).includes('plan.md'));

  // AbortSignal respected on baseline, archive, snapshot, surface
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => runCheck({ phase: 'snapshot' }, aborted.signal), { name: 'AbortError' });
  await assert.rejects(() => runCheck({ phase: 'surface' }, aborted.signal), { name: 'AbortError' });
  await assert.rejects(() => runRecord({ action: 'baseline' }, aborted.signal), { name: 'AbortError' });
  await assert.rejects(
    () => runRecord({ action: 'archive', author: 'j0k3r', reference: 'ok', commit: f.commitSha, archive_id: 1 }, aborted.signal),
    { name: 'AbortError' },
  );
  assert.ok(readdirSync(f.dir).includes('plan.md'));

  // Valid archive through workflow_record tool deletes change_dir and returns commit_sha & archive_id
  const archived = await runRecord({
    action: 'archive',
    author: 'j0k3r',
    reference: 'user:archive-ok',
    commit: f.commitSha.slice(0, 8).toUpperCase(),
    archive_id: 17,
  });
  assert.equal(archived.isError, false);
  assert.equal(archived.details.status, 'PASS');
  assert.equal(archived.details.action, 'archive');
  assert.equal(archived.details.deleted, true);
  assert.equal(archived.details.archive_id, 17);
  assert.equal(archived.details.commit_sha, f.commitSha);
  assert.equal(archived.details.source, f.dir);
  assert.equal(archived.details.destination, undefined);
  assert.ok(archived.content[0].text.includes(f.commitSha));
  assert.ok(archived.content[0].text.includes('17'));
  assert.throws(() => readdirSync(f.dir), /ENOENT/);
  assert.throws(() => readdirSync(join(f.root, 'openspec', 'archive')), /ENOENT/);
});

test('MINI-004: workflow-check preserves zero runtime dependencies and zero sibling-extension imports', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  const srcFiles = [
    '../index.ts',
    '../src/core/flow-check.ts',
    '../src/tools/workflow-check.ts',
    '../src/tools/workflow-record.ts',
    '../src/render/index.ts',
  ];
  for (const rel of srcFiles) {
    const content = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(content, /pi-persistent-memory|better-sqlite3/, `${rel} must remain independent of sibling extensions and SQLite`);
  }
});

function sorted(paths) {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function writeFileAt(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

// Broad Allowed Paths with a narrow Writable Paths surface.
function applyWideScopePlan(f, { allowed, writable, contracts } = {}) {
  const planPath = join(f.dir, 'plan.md');
  const scope = [
    '## Execution Scope',
    `- Root: ${f.root}`,
    '- Allowed Paths:',
    ...(allowed ?? [`${f.root}/src/**`, `${f.root}/**`]).map((entry) => `  - ${entry}`),
    '- Writable Paths:',
    ...(writable ?? [`${f.root}/src/**`]).map((entry) => `  - ${entry}`),
    '- Allowed Bash:',
    '  - node --check src/code.js',
    '- Notes: No Git mutations or unrelated changes.',
    '',
  ].join('\n');
  let text = readFileSync(planPath, 'utf8').replace(/## Execution Scope\n[\s\S]*?\n\n/, `${scope}\n`);
  if (contracts?.length) {
    text = text.replace('## Risks & Constraints', `## Project Contracts\n${contracts.map((entry) => `- ${entry}`).join('\n')}\n\n## Risks & Constraints`);
  }
  writeFileSync(planPath, text);
  const plan = checkWorkflow(f.dir, 'plan');
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'approval', plan_sha256: plan.plan_sha256 });
  return f;
}

function wideScopeFixture(t, options) {
  return applyWideScopePlan(fixture(t), options);
}

test('Git-ignored generated files never affect the pre- or post-change scan', (t) => {
  const f = wideScopeFixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.root });
  git('init', '-q');
  writeFileAt(join(f.root, '.gitignore'), '.react-router/\ntarget/\nbuild/\n');
  writeFileAt(join(f.root, 'src/.gitignore'), '*.tmp\n!keep.tmp\n');
  const router = writeFileAt(join(f.root, '.react-router/types/$chart.ts'), 'before');
  const build = writeFileAt(join(f.root, 'src/build/file.js'), 'before');
  const tracked = writeFileAt(join(f.root, 'src/build/tracked.js'), 'before');
  git('add', '-f', '--', 'src/build/tracked.js');
  const restored = writeFileAt(join(f.root, 'src/keep.tmp'), 'before');
  const ignored = writeFileAt(join(f.root, 'src/:odd\nname.tmp'), 'before');
  const before = recordWorkflow(f.dir, 'baseline', { label: 'before' }, { maxBaselineFiles: 4 });
  const baseline = () => JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8')).baselines.at(-1);
  assert.deepEqual(baseline().records.map(([path]) => path), sorted([join(f.root, '.gitignore'), join(f.root, 'src/.gitignore'), tracked, restored]));

  writeFileSync(router, 'after');
  rmSync(build);
  writeFileSync(ignored, 'after');
  writeFileAt(join(f.root, 'core/target/classes/App.class'), 'after');
  const after = recordWorkflow(f.dir, 'baseline', { label: 'after' });
  assert.equal(after.baseline_sha256, before.baseline_sha256);
  assert.deepEqual(checkWorkflow(f.dir, 'surface', { baseline_id: 'before' }).deltas, []);

  rmSync(tracked);
  writeFileSync(restored, 'after');
  const unignored = writeFileAt(join(f.root, 'core/dist/file.js'), 'after');
  const surface = checkWorkflow(f.dir, 'surface', { baseline_id: 'before' });
  assert.deepEqual(surface.deleted, [tracked]);
  assert.deepEqual(surface.modified, [restored]);
  assert.deepEqual(surface.candidate_files, sorted([tracked, restored]));
  assert.ok(surface.violations.some(({ type, path }) => type === 'out_of_surface' && path === unignored));
});

test('pre-existing baselines with git-ignored paths stay CLEAN without rewriting flow.json', (t) => {
  const f = wideScopeFixture(t);
  execFileSync('git', ['init', '-q'], { cwd: f.root });
  writeFileAt(join(f.root, '.gitignore'), '.react-router/\ntarget/\n');
  const report = writeFileAt(join(f.root, 'core/target/surefire-reports/TEST-AppTest.xml'), 'old\n');
  const types = writeFileAt(join(f.root, '.react-router/types/route.ts'), 'old\n');
  recordWorkflow(f.dir, 'baseline', { label: 'legacy' });

  const flowPath = join(f.dir, 'flow.json');
  const receipt = JSON.parse(readFileSync(flowPath, 'utf8'));
  receipt.baselines[0].records = [...receipt.baselines[0].records, [report, 'present', sha256('old\n')], [types, 'present', sha256('old\n')]]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  writeFileSync(flowPath, JSON.stringify(receipt, null, 2) + '\n');
  const receiptBefore = readFileSync(flowPath, 'utf8');

  writeFileSync(report, 'new\n');
  rmSync(types);
  writeFileAt(join(f.root, 'core/target/surefire-reports/TEST-NewTest.xml'), 'new\n');
  const deliverable = writeFileAt(join(f.root, 'src/app.js'), 'export const app = 1;\n');

  const surface = checkWorkflow(f.dir, 'surface', { baseline_id: 'legacy' });
  assert.equal(surface.surface_status, 'CLEAN');
  assert.deepEqual(surface.violations, []);
  assert.deepEqual(surface.created, [deliverable]);
  assert.deepEqual(surface.modified, []);
  assert.deepEqual(surface.deleted, []);
  assert.deepEqual(surface.candidate_files, [deliverable]);
  assert.equal(readFileSync(flowPath, 'utf8'), receiptBefore);
});

test('non-Git workspaces ignore .gitignore files and scan normally', (t) => {
  const f = wideScopeFixture(t);
  const gitignore = writeFileAt(join(f.root, '.gitignore'), 'target/\n*.tmp\n');
  const existing = writeFileAt(join(f.root, 'core/target/pre.txt'), 'before\n');
  recordWorkflow(f.dir, 'baseline', { label: 'non-git' });
  const baseline = JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8')).baselines.at(-1);
  assert.deepEqual(baseline.records.map(([path]) => path), sorted([gitignore, existing]));

  const created = writeFileAt(join(f.root, 'core/target/new.txt'), 'after\n');
  const tmpFile = writeFileAt(join(f.root, 'src/draft.tmp'), 'tmp\n');
  const surface = checkWorkflow(f.dir, 'surface', { baseline_id: 'non-git' });
  assert.equal(surface.surface_status, 'VIOLATIONS');
  assert.ok(surface.violations.some(({ type, path }) => type === 'out_of_surface' && path === created));
  assert.deepEqual(surface.candidate_files, [tmpFile]);
});

test('workflow-check opt-in guard reads .pi/extensions.json', async (t) => {
  const { existsSync, readFileSync: rfs } = await import('node:fs');
  // Test isExtensionEnabled logic directly without requiring Pi host package in unit suite
  const root = mkdtempSync(join(tmpdir(), 'pi-workflow-optin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const isEnabled = (cwd) => {
    try {
      const p = join(cwd, '.pi', 'extensions.json');
      if (!existsSync(p)) return false;
      const cfg = JSON.parse(rfs(p, 'utf8'));
      return Boolean(cfg && typeof cfg === 'object' && cfg['workflow-check'] === true);
    } catch { return false; }
  };
  assert.equal(isEnabled(root), false);
  mkdirSync(join(root, '.pi'), { recursive: true });
  writeFileSync(join(root, '.pi/extensions.json'), JSON.stringify({ 'workflow-check': false }));
  assert.equal(isEnabled(root), false);
  writeFileSync(join(root, '.pi/extensions.json'), JSON.stringify({ 'workflow-check': true }));
  assert.equal(isEnabled(root), true);
  // Confirm index.ts contains the guard calling isExtensionEnabled('workflow-check', cwd)
  const indexSrc = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
  assert.match(indexSrc, /if\s*\(!isExtensionEnabled\('workflow-check',\s*cwd\)\)\s*return;/);
});

test('Dual-Track Parallel TDD allows shared behavioral MINI between UNIT-TESTS and UNIT-IMPL with disjoint writable roots and Wave 2 remediation executors', (t) => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'test'), { recursive: true });
  const planPath = join(f.dir, 'plan.md');
  const dualTrackPlan = [
    '## Workflow Status',
    '- Status: READY',
    '- Blockers: None',
    '',
    '## Goal',
    'Implement user validation with Dual-Track Parallel TDD.',
    '',
    '## Scope & Exclusions',
    'Production code in src and tests in test; no config changes.',
    '',
    '## Execution Scope',
    `- Root: ${f.root}`,
    '- Allowed Paths:',
    `  - ${join(f.root, 'src/**')}`,
    `  - ${join(f.root, 'test/**')}`,
    '- Writable Paths:',
    `  - ${join(f.root, 'src/**')}`,
    `  - ${join(f.root, 'test/**')}`,
    '- Allowed Bash:',
    '  - node --test test/*.test.js',
    '- Notes: Strict write isolation between UNIT-TESTS and UNIT-IMPL.',
    '',
    '## MINI-001: Validate input contract',
    '- Contract: Export validateInput rejecting null/empty/whitespace values.',
    '- Acceptance: Returns normalized value for valid input and throws ValidationError for invalid inputs.',
    '- Canonical sources: User request.',
    '- Validation: Run node --test test/*.test.js after fan-in.',
    '- Depends on: None',
    '',
    '## MINI-002: Reject hostile characters',
    '- Contract: validateInput rejects control characters and oversized payloads.',
    '- Acceptance: Throws ValidationError with code INVALID_INPUT.',
    '- Canonical sources: User request.',
    '- Validation: Run node --test test/*.test.js after fan-in.',
    '- Depends on: MINI-001',
    '',
    '## Parallel Units',
    `- UNIT-TESTS: MINI-001, MINI-002 | Writable: ${join(f.root, 'test/**')}`,
    `- UNIT-IMPL: MINI-001, MINI-002 | Writable: ${join(f.root, 'src/**')}`,
    '',
    '## Integrated Validation',
    '- Owner: Orchestrator',
    '- Command: node --test test/*.test.js',
    '',
    '## Risks & Constraints',
    'Dual-Track Parallel TDD separates test authoring from production implementation.',
    '',
    '## Open Decisions',
    'None',
    '',
    '## Next Permitted Action',
    'Check plan and authorize apply.',
    '',
  ].join('\n');
  writeFileSync(planPath, dualTrackPlan);

  const plan = checkWorkflow(f.dir, 'plan');
  assert.equal(plan.contract_count, 2);
  recordWorkflow(f.dir, 'authorize', { author: 'j0k3r', reference: 'dual-track approval', plan_sha256: plan.plan_sha256 });
  recordWorkflow(f.dir, 'baseline', { label: 'wave-1' });

  // Wave 1 parallel outputs in strictly disjoint roots
  const prodFile = writeFileAt(join(f.root, 'src/validator.js'), 'export function validateInput(v) { return String(v).trim(); }\n');
  const testFile = writeFileAt(join(f.root, 'test/validator.test.js'), 'import assert from "node:assert/strict";\n');
  const ready = '## Workflow Status\n- Status: READY\n- Blockers: None\n';
  writeFileSync(join(f.dir, 'apply-UNIT-TESTS.md'), `${ready}\n## Implementation Summary\nMINI-001, MINI-002\n`);
  writeFileSync(join(f.dir, 'apply-UNIT-IMPL.md'), `${ready}\n## Implementation Summary\nMINI-001, MINI-002\n`);

  const surface = checkWorkflow(f.dir, 'surface', { baseline_id: 'wave-1' });
  assert.equal(surface.surface_status, 'CLEAN');
  assert.deepEqual(surface.by_owner['UNIT-IMPL']?.created, [prodFile]);
  assert.deepEqual(surface.by_owner['UNIT-TESTS']?.created, [testFile]);

  // Wave 2 remediation adds a 3rd executor identity; all 3 are recorded and blocked from verify
  writeFileSync(prodFile, 'export function validateInput(v) { if (!v || !v.trim()) throw new Error("INVALID_INPUT"); return v.trim(); }\n');
  recordWorkflow(f.dir, 'candidate', {
    executors: ['session-tests-w1', 'session-impl-w1', 'session-impl-w2'],
    files: surface.candidate_files,
  });
  checkWorkflow(f.dir, 'verify');

  writeFileSync(join(f.dir, 'verify.md'), [
    ready,
    '## Verification Result',
    'Verification Result: PASS',
    '## Evidence Matrix',
    '| MINI-001 | test + code check | PASS |',
    '| MINI-002 | hostile input check | PASS |',
  ].join('\n'));
  assert.throws(
    () => recordWorkflow(f.dir, 'verify', { executor: 'session-impl-w2' }),
    /independent session\/task executor/,
  );
  recordWorkflow(f.dir, 'verify', { executor: 'session-verifier' });
  checkWorkflow(f.dir, 'deliver');
});

test('Dual-Track Parallel TDD supports matching suffixed pairs and Apply Sequence while rejecting invalid sharing and missing Integrated Validation', (t) => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'src/auth'), { recursive: true });
  mkdirSync(join(f.root, 'test/auth'), { recursive: true });
  mkdirSync(join(f.root, 'src/shared'), { recursive: true });

  const makePlan = ({ sequenceBlock = '', unitsBlock, integratedBlock = '## Integrated Validation\n- Owner: Orchestrator\n- Command: node --test\n' }) => [
    '## Workflow Status',
    '- Status: READY',
    '- Blockers: None',
    '',
    '## Goal',
    'Test Dual-Track validation boundaries.',
    '',
    '## Scope & Exclusions',
    'Auth module and tests.',
    '',
    '## Execution Scope',
    `- Root: ${f.root}`,
    '- Allowed Paths:',
    `  - ${join(f.root, 'src/**')}`,
    `  - ${join(f.root, 'test/**')}`,
    '- Writable Paths:',
    `  - ${join(f.root, 'src/**')}`,
    `  - ${join(f.root, 'test/**')}`,
    '- Allowed Bash:',
    '  - node --test',
    '- Notes: Isolated test.',
    '',
    '## MINI-001: Contract stub',
    '- Contract: Export AuthResult type.',
    '- Acceptance: Compiles cleanly.',
    '- Canonical sources: User request.',
    '- Validation: Typecheck.',
    '- Depends on: None',
    '',
    '## MINI-002: Auth behavior',
    '- Contract: Reject invalid credentials.',
    '- Acceptance: Returns 401.',
    '- Canonical sources: User request.',
    '- Validation: Unit tests.',
    '- Depends on: MINI-001',
    '',
    sequenceBlock,
    '## Parallel Units',
    unitsBlock,
    '',
    integratedBlock,
    '## Risks & Constraints',
    'Bounded test.',
    '',
    '## Open Decisions',
    'None',
    '',
    '## Next Permitted Action',
    'Check plan.',
    '',
  ].join('\n');

  // Valid: Preparation + suffixed Dual-Track pair UNIT-TESTS-AUTH / UNIT-IMPL-AUTH
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    sequenceBlock: '## Apply Sequence\n- Preparation: MINI-001\n- Integration: None\n',
    unitsBlock: [
      `- UNIT-TESTS-AUTH: MINI-002 | Writable: ${join(f.root, 'test/auth/**')}`,
      `- UNIT-IMPL-AUTH: MINI-002 | Writable: ${join(f.root, 'src/auth/**')}`,
    ].join('\n'),
  }));
  assert.equal(checkWorkflow(f.dir, 'plan').contract_count, 2);

  // Reject: Dual-Track shared MINI without Integrated Validation
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    unitsBlock: [
      `- UNIT-TESTS: MINI-001, MINI-002 | Writable: ${join(f.root, 'test/**')}`,
      `- UNIT-IMPL: MINI-001, MINI-002 | Writable: ${join(f.root, 'src/**')}`,
    ].join('\n'),
    integratedBlock: '',
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Integrated Validation/);

  // Reject: mismatched suffixes cannot share a MINI
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    sequenceBlock: '## Apply Sequence\n- Preparation: MINI-001\n- Integration: None\n',
    unitsBlock: [
      `- UNIT-TESTS-AUTH: MINI-002 | Writable: ${join(f.root, 'test/auth/**')}`,
      `- UNIT-IMPL-BILLING: MINI-002 | Writable: ${join(f.root, 'src/auth/**')}`,
    ].join('\n'),
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Invalid parallel MINI ownership/);

  // Reject: arbitrary units UNIT-A and UNIT-B still cannot share a MINI
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    sequenceBlock: '## Apply Sequence\n- Preparation: MINI-001\n- Integration: None\n',
    unitsBlock: [
      `- UNIT-A: MINI-002 | Writable: ${join(f.root, 'test/auth/**')}`,
      `- UNIT-B: MINI-002 | Writable: ${join(f.root, 'src/auth/**')}`,
    ].join('\n'),
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Invalid parallel MINI ownership/);

  // Reject: Preparation cannot share a MINI with UNIT-TESTS or UNIT-IMPL
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    sequenceBlock: '## Apply Sequence\n- Preparation: MINI-001\n- Integration: None\n',
    unitsBlock: [
      `- UNIT-TESTS: MINI-001, MINI-002 | Writable: ${join(f.root, 'test/**')}`,
      `- UNIT-IMPL: MINI-002 | Writable: ${join(f.root, 'src/**')}`,
    ].join('\n'),
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Invalid parallel MINI ownership/);

  // Reject: duplicate MINI inside the same unit
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    unitsBlock: [
      `- UNIT-TESTS: MINI-001, MINI-001 | Writable: ${join(f.root, 'test/**')}`,
      `- UNIT-IMPL: MINI-001, MINI-002 | Writable: ${join(f.root, 'src/**')}`,
    ].join('\n'),
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /Invalid parallel MINI ownership/);

  // Reject: overlapping writable surfaces even in Dual-Track
  writeFileSync(join(f.dir, 'plan.md'), makePlan({
    unitsBlock: [
      `- UNIT-TESTS: MINI-001, MINI-002 | Writable: ${join(f.root, 'src/**')}`,
      `- UNIT-IMPL: MINI-001, MINI-002 | Writable: ${join(f.root, 'src/auth/**')}`,
    ].join('\n'),
  }));
  assert.throws(() => checkWorkflow(f.dir, 'plan'), /overlapping write surfaces/);
});

test('multi-session flow.json tracks orchestrator sessions across authorize, baseline, candidate, verify, and surfaces them on deliver', async (t) => {
  const f = fixture(t);
  const checkTool = createWorkflowCheckTool();
  const recordTool = createWorkflowRecordTool(async (_path, fn) => fn());
  const ctxFor = (sid) => ({ cwd: f.root, sessionManager: { getSessionId: () => sid } });

  const planRes = await checkTool.execute('p', { change_dir: f.dir, phase: 'plan' }, undefined, undefined, ctxFor('sess-1'));
  assert.equal(planRes.isError, false);

  // Authorize in sess-2 while supplying pre-authorize rotated sess-1 via optional session_ids
  const authRes = await recordTool.execute('a', {
    change_dir: f.dir,
    action: 'authorize',
    author: 'j0k3r',
    reference: 'approved',
    plan_sha256: planRes.details.plan_sha256,
    session_ids: ['sess-1'],
  }, undefined, undefined, ctxFor('sess-2'));
  assert.equal(authRes.isError, false);
  assert.deepEqual(authRes.details.sessions, ['sess-1', 'sess-2']);

  // Baseline in same sess-2 deduplicates
  const baseRes = await recordTool.execute('b', {
    change_dir: f.dir,
    action: 'baseline',
    label: 'wave-1',
  }, undefined, undefined, ctxFor('sess-2'));
  assert.equal(baseRes.isError, false);
  assert.deepEqual(baseRes.details.sessions, ['sess-1', 'sess-2']);

  // Candidate in rotated sess-3 appends sess-3
  const code = join(f.root, 'src/code.js');
  writeFileSync(code, 'export default 1;');
  writeFileSync(join(f.dir, 'apply.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n');
  const candRes = await recordTool.execute('c', {
    change_dir: f.dir,
    action: 'candidate',
    executors: ['impl-child-1'],
    files: [code],
  }, undefined, undefined, ctxFor('sess-3'));
  assert.equal(candRes.isError, false);
  assert.deepEqual(candRes.details.sessions, ['sess-1', 'sess-2', 'sess-3']);

  // Verify in resumed sess-4 appends sess-4
  writeFileSync(join(f.dir, 'verify.md'), '## Workflow Status\n- Status: READY\n- Blockers: None\n\n## Verification Result\nVerification Result: PASS\n## Evidence Matrix\n| MINI-001 | ok | PASS |\n');
  const verRes = await recordTool.execute('v', {
    change_dir: f.dir,
    action: 'verify',
    executor: 'verify-child-1',
  }, undefined, undefined, ctxFor('sess-4'));
  assert.equal(verRes.isError, false);
  assert.deepEqual(verRes.details.sessions, ['sess-1', 'sess-2', 'sess-3', 'sess-4']);

  // Deliver surfaces full sessions list in details and text
  const delRes = await checkTool.execute('d', { change_dir: f.dir, phase: 'deliver' }, undefined, undefined, ctxFor('sess-4'));
  assert.equal(delRes.isError, false);
  assert.deepEqual(delRes.details.sessions, ['sess-1', 'sess-2', 'sess-3', 'sess-4']);
  assert.match(delRes.content[0].text, /Sessions: sess-1, sess-2, sess-3, sess-4/);

  // Receipt persisted cleanly on disk
  const stored = JSON.parse(readFileSync(join(f.dir, 'flow.json'), 'utf8'));
  assert.deepEqual(stored.sessions, ['sess-1', 'sess-2', 'sess-3', 'sess-4']);

  // Reject invalid session_ids (empty array or whitespace entry)
  await assert.rejects(
    recordTool.execute('bad1', { change_dir: f.dir, action: 'baseline', session_ids: [] }, undefined, undefined, ctxFor('sess-4')),
    /Invalid workflow_record/,
  );
  await assert.rejects(
    recordTool.execute('bad2', { change_dir: f.dir, action: 'baseline', session_ids: ['   '] }, undefined, undefined, ctxFor('sess-4')),
    /Invalid workflow_record/,
  );
});
