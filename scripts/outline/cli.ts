// Outline spec tool.
//   lint  <specDir>            check the spec's own rules
//   check <specDir>            lint, then compare the spec's references with the code
//   build <specDir> [--skip-drift] [--no-flow] [--no-docs]
//                              check, then write the Flow Control project and the Markdown pages
// Run through npm so the TypeScript loader is set up: npm run outline:build -- <specDir>
import path from 'node:path';
import { checkDrift } from './drift.ts';
import { emitDocs } from './emit-docs.ts';
import { emitFlowFile } from './emit-flow.ts';
import { buildGraph, graphHash } from './graph.ts';
import { lintSpec } from './lint.ts';
import { loadSpec, SpecError } from './load.ts';

function fail(problems: string[], title: string): never {
  console.error(`${title}: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

function main(argv: string[]): void {
  const [command, specDir, ...flags] = argv;
  if (!['lint', 'check', 'build'].includes(command ?? '') || !specDir) {
    console.error('Usage: outline <lint|check|build> <specDir> [--skip-drift] [--no-flow] [--no-docs]');
    process.exit(2);
  }

  const spec = loadSpec(specDir);
  const problems = lintSpec(spec);
  if (problems.length) fail(problems, 'Spec lint failed');
  const features = spec.groups.reduce((n, g) => n + g.features.length, 0);
  const steps = spec.groups.reduce((n, g) => n + g.features.reduce((m, f) => m + f.steps.length, 0), 0);
  console.log(`Spec is valid: ${spec.groups.length} groups, ${features} features, ${steps} steps.`);
  if (command === 'lint') return;

  if (!flags.includes('--skip-drift')) {
    const drift = checkDrift(spec);
    if (drift.length) fail(drift, 'Spec is out of step with the code');
    console.log('Spec matches the code.');
  }
  if (command === 'check') return;

  const graph = buildGraph(spec);
  console.log(`Graph hash ${graphHash(graph).slice(0, 16)}: ${graph.flows.length} flows.`);
  if (!flags.includes('--no-flow')) {
    const file = path.resolve(spec.dir, spec.config.output.flow);
    emitFlowFile(spec, graph, file);
    console.log(`Wrote ${file}`);
  }
  if (!flags.includes('--no-docs')) {
    const dir = path.resolve(spec.dir, spec.config.output.docs);
    const written = emitDocs(spec, graph, dir);
    console.log(`Wrote ${written.length} pages in ${dir}`);
  }
}

try {
  main(process.argv.slice(2));
} catch (err) {
  if (err instanceof SpecError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}
