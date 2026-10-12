import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const EXCLUDED_DIRECTORY_NAMES = new Set(['node_modules', '.git']);

async function collectFiles(directory, root, result = []) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));
  for (const entry of entries) {
    if (EXCLUDED_DIRECTORY_NAMES.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relativePath = path.relative(root, absolute).split(path.sep).join('/');
    if (relativePath === 'fixtures/out' || relativePath.startsWith('fixtures/out/')) continue;
    if (entry.isSymbolicLink()) throw new Error('The installed plugin tree contains a symbolic link and cannot be fingerprinted safely.');
    if (entry.isDirectory()) await collectFiles(absolute, root, result);
    else if (entry.isFile()) result.push({ absolute, relative: path.relative(root, absolute).split(path.sep).join('/') });
  }
  return result;
}

async function hashFile(filePath) {
  return createHash('sha256').update(await readFile(filePath)).digest('hex');
}

async function hashPluginTree() {
  const files = await collectFiles(PACKAGE_ROOT, PACKAGE_ROOT);
  files.sort((left, right) => left.relative < right.relative ? -1 : left.relative > right.relative ? 1 : 0);
  const outer = createHash('sha256');
  for (const file of files) {
    const inner = createHash('sha256')
      .update(file.relative, 'utf8')
      .update(Buffer.from([0]))
      .update(await readFile(file.absolute))
      .digest();
    outer.update(inner);
  }
  return outer.digest('hex');
}

export async function createAnalysisProvenance(runnerScriptPath) {
  const packageJsonPath = path.join(PACKAGE_ROOT, 'package.json');
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  const policyPaths = {
    statistical_policy_sha256: path.join(PACKAGE_ROOT, 'docs', 'statistical-policy.md'),
    rule_register_sha256: path.join(PACKAGE_ROOT, 'docs', 'rule-register.json'),
    skill_sha256: path.join(PACKAGE_ROOT, 'skills', 'evidence-adjudication', 'SKILL.md'),
  };
  const policyHashes = {};
  for (const [key, filePath] of Object.entries(policyPaths)) policyHashes[key] = await hashFile(filePath);
  return {
    plugin_version: packageJson.version,
    plugin_tree_sha256: await hashPluginTree(),
    runner_script_sha256: await hashFile(runnerScriptPath),
    plugin_manifest_sha256: await hashFile(packageJsonPath),
    ...policyHashes,
  };
}
