import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWebsearchTools } from './src/tools.js';

function isExtensionEnabled(name: string, cwd = process.cwd()): boolean {
  const sessionMode = process.env.PI_TOOLS_MANAGER_SESSION_MODE;
  if (sessionMode === 'full' || sessionMode === 'minimal') return true;
  try {
    const configPath = join(cwd, '.pi', 'extensions.json');
    if (!existsSync(configPath)) return false;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    return Boolean(config && typeof config === 'object' && config[name] === true);
  } catch {
    return false;
  }
}

export default function websearchExtension(pi: any): void {
  if (!isExtensionEnabled('websearch')) return;
  registerWebsearchTools(pi);
}
