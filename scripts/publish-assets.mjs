import { copyFileSync, writeFileSync } from 'node:fs'
copyFileSync('THIRD-PARTY.txt', 'dist/THIRD-PARTY.txt')
copyFileSync('LICENSE', 'dist/LICENSE.txt')
writeFileSync('dist/.nojekyll', '')
