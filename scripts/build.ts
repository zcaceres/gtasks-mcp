const commit = process.env.GTASKS_BUILD_COMMIT?.trim() ?? '';

const result = await Bun.build({
  entrypoints: ['src/index.ts', 'src/cli.ts'],
  outdir: 'dist',
  target: 'node',
  packages: 'external',
  define: {
    __GTASKS_BUILD_COMMIT__: JSON.stringify(commit),
  },
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

for (const output of result.outputs) {
  const name = output.path.split('/').at(-1) ?? output.path;
  console.log(`Built ${name} (${(output.size / 1024).toFixed(2)} KB)`);
}
