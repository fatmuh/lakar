// Guard: Lakar needs Node >= 26. Fails deterministically before tsc/vitest runs.
const REQUIRED_MAJOR = 26;
const major = Number(process.versions.node.split('.')[0]);
if (!(major >= REQUIRED_MAJOR)) {
  console.error(
    `Lakar needs Node >= ${REQUIRED_MAJOR}, but this is Node ${process.versions.node} (${process.execPath}).\n` +
      'Run it through /opt/node-26/bin/pnpm (see tools/node26/README.md).',
  );
  process.exit(1);
}
