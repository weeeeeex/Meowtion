import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import {readFileSync,readdirSync} from 'node:fs'
import {createRequire} from 'node:module'

const iconLicense = {
  name: 'noto3d-font-license',
  generateBundle() {
    this.emitFile({type:'asset',fileName:'licenses/Noto-3D-OFL-1.1.txt',source:readFileSync(new URL('../licenses/Noto-3D-OFL-1.1.txt',import.meta.url))})
  },
}
// Reuse the editor's parser in the offline pnpm cache as well as fresh builds.
const editor = createRequire(createRequire(import.meta.url).resolve('@blocknote/core'))
const alias = {unified:editor.resolve('unified'),'remark-parse':editor.resolve('remark-parse')}
// During local development serve the same paths without fetching 4,001 URL
// modules on every fixture load. Production uses Vite's hashed asset manifest.
const devIcons = {
  name:'local-icon-urls', apply:'serve', enforce:'pre',
  transform(code,id) {
    if(!id.endsWith('/ui/pageIcons.ts'))return
    const names=readdirSync(new URL('./ui/noto3d/',import.meta.url)).filter(n=>/^emoji_u.*\.webp$/.test(n))
    const urls=Object.fromEntries(names.map(n=>[`./noto3d/${n}`,`/ui/noto3d/${n}`]))
    return code.replace(/import\.meta\.glob<string>\([^)]*\)/,JSON.stringify(urls))
  },
}
export default defineConfig({
  cacheDir: process.env.MEOWTION_VITE_CACHE,
  server: {watch:{ignored:['**/qa/.output/**','**/target/**','**/gen/**']}},
  plugins:[react(),iconLicense,devIcons],resolve:{alias},build:{target:'chrome120',chunkSizeWarningLimit:3500},
})
