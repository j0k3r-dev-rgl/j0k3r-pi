import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileMutationQueue, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { createWorkflowCheckTool } from './src/tools/workflow-check.ts';
import { createWorkflowRecordTool } from './src/tools/workflow-record.ts';
import { createWorkflowToolPresentation } from './src/render/index.js';

export function isExtensionEnabled(name: string, cwd = process.cwd()): boolean {
  const sessionMode = process.env.PI_TOOLS_MANAGER_SESSION_MODE;
  if (sessionMode === 'full') return true;
  if (sessionMode === 'minimal') return false;
  try {
    const configPath = join(cwd, '.pi', 'extensions.json');
    if (!existsSync(configPath)) return false;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    return Boolean(config && typeof config === 'object' && config[name] === true);
  } catch {
    return false;
  }
}

export default function workflowCheckExtension(pi: ExtensionAPI, options: { cwd?: string } = {}) {
  const cwd = options.cwd ?? process.cwd();
  if (!isExtensionEnabled('workflow-check', cwd)) return;
  pi.registerTool({ ...createWorkflowCheckTool(), ...createWorkflowToolPresentation('workflow_check') } as any);
  pi.registerTool({ ...createWorkflowRecordTool(withFileMutationQueue), ...createWorkflowToolPresentation('workflow_record') } as any);
}
