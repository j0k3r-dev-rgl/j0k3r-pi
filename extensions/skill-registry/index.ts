import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSkillRegistryConfig } from './src/config.js';
import { registerSkillRegistryCommands } from './src/commands.js';
import { registerSkillRegistryTools } from './src/tools.js';

function readExtensionsJsonFlag(name: string, cwd: string): boolean | undefined {
  try {
    const configPath = join(cwd, '.pi', 'extensions.json');
    if (!existsSync(configPath)) return undefined;
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config && typeof config === 'object' && typeof config[name] === 'boolean') {
      return config[name];
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function isExtensionEnabled(cwd = process.cwd()): boolean {
  const sessionMode = process.env.PI_TOOLS_MANAGER_SESSION_MODE;
  if (sessionMode === 'full') return true;
  if (sessionMode === 'minimal') return false;
  const managerFlag = readExtensionsJsonFlag('skill-registry', cwd);
  if (managerFlag !== undefined) return managerFlag;
  return readSkillRegistryConfig(cwd).enabled;
}

export default function skillRegistryExtension(pi: any): void {
  if (!isExtensionEnabled(process.cwd())) return;

  registerSkillRegistryTools(pi);
  registerSkillRegistryCommands(pi);
}
