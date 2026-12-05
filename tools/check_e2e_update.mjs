import {readFileSync} from 'node:fs';

const report = JSON.parse(readFileSync('test-results/results.json', 'utf8'));
function specs(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
}
const updates = specs(report).filter(spec => spec.tags.some(tag => tag.replace(/^@/, '') === 'v3-update'));
for (const project of ['desktop', 'telefon']) {
  const runs = updates.flatMap(spec => spec.tests).filter(test => test.projectName === project);
  if (runs.length !== 1 || runs[0].status !== 'expected' || runs[0].results[0]?.status !== 'passed') {
    throw new Error(`Aktualizacja v3 do v4 musi przejść za pierwszym razem w projekcie ${project}.`);
  }
  console.log(`Aktualizacja v3 do v4 zaliczona w projekcie ${project}.`);
}
