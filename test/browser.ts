import page from './browser.html'

// Serve the real WebGL API check without requiring a headless software driver.
const server = Bun.serve({
  hostname: '127.0.0.1', port: 4194, routes: { '/': page }, development: false,
})
console.log(`GPU browser check: ${server.url}`)
