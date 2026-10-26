import { basename } from 'node:path'
import page from './examples/map/index.html'
import { build_site } from './scripts/build'

// Measurements default to a production bundle without HMR or runtime freezing.
const development = process.argv.includes('--dev')
let routes: Record<string, Bun.HTMLBundle | Response> = { '/': page }
if (!development) {
  const result = await build_site()
  routes = Object.fromEntries(result.outputs.map(output => [
    basename(output.path) === 'index.html' ? '/' : `/${basename(output.path)}`,
    new Response(output, { headers: { 'Content-Type': output.type } }),
  ]))
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT ?? 3032),
  routes,
  development: development ? { hmr: true, console: true } : false,
})
console.log(`Gum rendering lab: ${server.url} (${development ? 'development' : 'production'})`)
