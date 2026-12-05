// Sets the app version in tauri.conf.json, package.json, Cargo.toml and Cargo.lock.
// Usage: node tools/bump-version.mjs 1.0.32
import fs from 'node:fs'

const v = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(v ?? '')) {
  console.error('usage: node tools/bump-version.mjs <x.y.z>')
  process.exit(2)
}
const sub = (file, re, to) => {
  const s = fs.readFileSync(file, 'utf8')
  if (!re.test(s)) throw new Error(`no version in ${file}`)
  fs.writeFileSync(file, s.replace(re, to))
}
sub('src-tauri/tauri.conf.json', /"version":\s*"[^"]+"/, `"version": "${v}"`)
sub('package.json', /^(\s*"version":\s*)"[^"]+"/m, `$1"${v}"`)
sub('src-tauri/Cargo.toml', /^version\s*=\s*"[^"]+"/m, `version = "${v}"`)
sub('src-tauri/Cargo.lock', /(name = "anime-seven-desktop"\r?\nversion = )"[^"]+"/, `$1"${v}"`)
console.log(`version ${v}`)
