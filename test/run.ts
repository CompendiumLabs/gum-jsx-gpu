import { build_site } from '../scripts/build'

// This experimental package has no new core algorithms; check its browser bundle.
await build_site()
console.log('ok - rendering lab browser build')
