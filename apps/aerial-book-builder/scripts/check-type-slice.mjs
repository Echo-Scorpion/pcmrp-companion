import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export function partition(files, fraction) {
  const match = /^([1-9]\d?)\/([1-9]\d?)$/.exec(fraction);
  if (!match || +match[1] > +match[2] || +match[2] > 32)
    throw Error('Expected i/n with 1 <= i <= n <= 32');
  const [, index, total] = match.map(Number);
  return files.slice(
    Math.floor(((index - 1) * files.length) / total),
    Math.floor((index * files.length) / total),
  );
}

const host = {
  getCanonicalFileName: (name) => name,
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getNewLine: () => '\n',
};

function config(project) {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    project,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw Error(ts.formatDiagnostics([diagnostic], host));
      },
    },
  );
  if (!parsed || parsed.errors.length)
    throw Error(ts.formatDiagnostics(parsed?.errors ?? [], host) || 'Invalid project');
  return parsed;
}

// Keep every module and ambient declaration in the program. Only stop the
// checker from retaining every other file's full diagnostic state in this run.
export function typeSlice(project, fraction) {
  const settings = config(project);
  if (
    !settings.options.noEmit ||
    !settings.options.skipLibCheck ||
    settings.options.declaration ||
    settings.options.composite ||
    settings.projectReferences?.length
  )
    throw Error('Expected a no-emit leaf project with skipLibCheck and no declaration output');
  const program = ts.createProgram({
    rootNames: settings.fileNames,
    options: { ...settings.options, incremental: true },
    projectReferences: settings.projectReferences,
    configFileParsingDiagnostics: settings.errors,
  });
  const sources = program
    .getSourceFiles()
    .filter((f) => !f.isDeclarationFile)
    .sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0));
  const batch = partition(sources, fraction);
  const diagnostics = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ];
  const hash = createHash('sha256').update(ts.version).update(readFileSync(project));
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) {
      diagnostics.push(
        ...program.getSyntacticDiagnostics(file),
        ...program.getSemanticDiagnostics(file),
      );
    }
    hash
      .update(relative(dirname(project), file.fileName))
      .update('\0')
      .update(file.text)
      .update('\0');
  }
  for (const file of batch) {
    diagnostics.push(
      ...program.getSyntacticDiagnostics(file),
      ...program.getSemanticDiagnostics(file),
    );
  }
  return {
    checked: batch.length,
    total: sources.length,
    hash: hash.digest('hex'),
    diagnostics: ts.sortAndDeduplicateDiagnostics(diagnostics),
  };
}

export function sourceProjects(root) {
  const { fileNames, projectReferences } = config(root);
  if (fileNames.length || !projectReferences?.length)
    throw Error('Expected a solution with project references');
  // Slices run on the complete original no-emit graph. They should work
  // before a build and never rely on declarations from an earlier build.
  // Vite reads direct references when choosing transform options. Collapse
  // the catalog, runtime and test roots back to one graph for source slices.
  const stages = new Set(['tsconfig.catalog.json', 'tsconfig.runtime.json', 'tsconfig.tests.json']);
  const projects = projectReferences.map((reference) => {
    const project = ts.resolveProjectReferencePath(reference);
    return stages.has(basename(project)) ? resolve(dirname(project), 'tsconfig.app.json') : project;
  });
  return [...new Set(projects)];
}

function main(fraction) {
  for (const project of sourceProjects(resolve('tsconfig.json'))) {
    console.log('Checking', basename(project), fraction);
    const result = typeSlice(project, fraction);
    console.log(
      'CHECKED',
      basename(project),
      fraction,
      result.checked,
      'of',
      result.total,
      result.hash,
    );
    if (result.diagnostics.length) {
      console.error(ts.formatDiagnostics(result.diagnostics, host));
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]);
}
