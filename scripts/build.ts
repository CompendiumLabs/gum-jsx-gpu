// Use the same production bundle for the server, static export, and build check.
export async function build_site(outdir?: string) {
  const result = await Bun.build({
    entrypoints: [new URL('../examples/map/index.html', import.meta.url).pathname],
    target: 'browser',
    outdir,
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
      __GUM_FREEZE__: 'false',
      __BENCH_BUILD__: '"production"',
    },
  })
  if (!result.success) throw new AggregateError(result.logs, 'Rendering lab build failed')
  return result
}

if (import.meta.main) {
  const result = await build_site(new URL('../dist', import.meta.url).pathname)
  console.log(`Built ${result.outputs.length} files in dist/`)
}
