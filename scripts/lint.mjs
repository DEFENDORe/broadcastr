// Keeps the code easy to find your way in (npm run lint). What the compiler doesn't look at:
//
//   - every file starts with a comment saying what it is for
//   - no line of code is longer than 120 characters, unless it is a long text that can't be broken
//   - no files that import each other in a circle (types may)
//   - nothing is exported that no other file uses
//   - no pattern looks back, (?<= or (?<!, in what a browser runs: Safari before 16.4 stops at one, wherever it is
//   - a stylesheet has one subject, says it in its first line, and stays short enough to read; styles.css names them all
//   - the web client asks and tells in dialogs and notes of its own, never in the browser's: over a full-screen video
//     those end the full screen or don't show
//
// It needs nothing but the TypeScript the project is built with.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGES = ['core', 'server', 'web', 'desktop']
const MAX = 120
/** …and a stylesheet no more lines than this */
const MAX_STYLES = 600
/** A text at least this long may be what makes a line too long */
const LONG_TEXT = 40
const { SyntaxKind: Kind } = ts

const problems = []
const problem = (file, line, text) => problems.push(`${relative(ROOT, file)}:${line}  ${text}`)

const sources = PACKAGES.flatMap((p) => filesIn(join(ROOT, 'packages', p, 'src'))).map((file) => {
  const text = readFileSync(file, 'utf8')
  return { file, text, ast: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) }
})
for (const s of sources) {
  if (!/^(#!.*\n)?(\/\/|\/\*)/.test(s.text)) problem(s.file, 1, 'starts without a comment saying what it is for')
  findLongLines(s)
  if (/packages\/(core|web)\//.test(relative(ROOT, s.file).replaceAll('\\', '/'))) findLookingBack(s)
  if (relative(ROOT, s.file).replaceAll('\\', '/').startsWith('packages/web/')) findBrowserBoxes(s)
}
const imports = new Map(sources.map((s) => [s.file, importsOf(s)]))
findCircles()
lookAtStyles()
findUnusedExports()

if (problems.length) {
  console.log(problems.join('\n'))
  console.log(`\n${problems.length} to look at`)
  process.exit(1)
}
console.log(`${sources.length} files, nothing to complain about`)

function lookAtStyles () {
  const src = join(ROOT, 'packages', 'web', 'src')
  const all = join(src, 'styles.css')
  const named = readFileSync(all, 'utf8')
  for (const name of readdirSync(join(src, 'styles'))) {
    const file = join(src, 'styles', name)
    const lines = readFileSync(file, 'utf8').split('\n')
    if (!lines[0].startsWith('/*')) problem(file, 1, 'starts without a comment saying what it is for')
    if (lines.length > MAX_STYLES) problem(file, MAX_STYLES, `is ${lines.length} lines long: give a part of it a file`)
    if (!named.includes(`'./styles/${name}'`)) problem(all, 1, `leaves out styles/${name}`)
    lines.forEach((l, i) => { if (l.length > MAX) problem(file, i + 1, `is ${l.length} characters long`) })
  }
}

function filesIn (dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesIn(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [])
}

function findLongLines ({ file, text, ast }) {
  const lines = text.split('\n')
  const long = new Set(lines.flatMap((l, i) => l.length > MAX ? [i] : []))
  if (!long.size) return
  const lineOf = (pos) => ast.getLineAndCharacterOfPosition(pos).line
  const visit = (node) => {
    const unbreakable = ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isJsxText(node)
      || node.kind === Kind.RegularExpressionLiteral
    if (unbreakable && node.end - node.getStart(ast) >= LONG_TEXT) {
      for (let l = lineOf(node.getStart(ast)); l <= lineOf(node.end); l++) long.delete(l)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  for (const l of long) problem(file, l + 1, `${lines[l].length} characters long (${MAX} at most)`)
}

/** alert(), confirm(), prompt(), new Notification(), and the bubble a form shows at a box that is `required` */
function findBrowserBoxes ({ file, ast }) {
  const BOXES = /^((window|globalThis|self)\.)?(alert|confirm|prompt|Notification)$/
  const visit = (node) => {
    const called = (ts.isCallExpression(node) || ts.isNewExpression(node)) && BOXES.test(node.expression.getText(ast))
    if (called || (ts.isJsxAttribute(node) && node.name.getText(ast) === 'required')) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
      problem(file, line, "a box of the browser's own: use ask() (ui/ask.ts), askWhich() or toast()")
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

/** (in a pattern or in a text, as one made at run time is what the build can't warn about) */
function findLookingBack ({ file, ast }) {
  const visit = (node) => {
    const text = node.kind === Kind.RegularExpressionLiteral || ts.isStringLiteralLike(node)
      || [Kind.TemplateHead, Kind.TemplateMiddle, Kind.TemplateTail].includes(node.kind)
    if (text && /\(\?<[=!]/.test(node.getText(ast))) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
      problem(file, line, 'a pattern that looks back, which Safari before 16.4 stops at')
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

/** What a file takes from the others: which file, which names, and whether anything but types */
function importsOf ({ file, ast }) {
  const out = []
  const add = (path, names, value) => {
    const base = path.startsWith('.') ? resolve(dirname(file), path)
      : path.startsWith('@broadcastr/core/') ? join(ROOT, 'packages/core/src', path.slice('@broadcastr/core/'.length))
      : undefined
    const from = base && ['.ts', '.tsx', '/index.ts'].map((end) => base + end).find((p) => existsSync(p))
    if (from) out.push({ from, names, value })
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const what = node.importClause
      const named = what?.namedBindings
      const list = named && ts.isNamedImports(named) ? named.elements : undefined
      const types = !!what?.isTypeOnly || (!what?.name && !!list?.length && list.every((e) => e.isTypeOnly))
      add(node.moduleSpecifier.text, list?.map((e) => (e.propertyName ?? e.name).text) ?? ['*'], !types)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      add(node.moduleSpecifier.text, ['*'], !node.isTypeOnly)
    } else if (ts.isImportTypeNode(node)) {
      add(node.argument.literal.text, ['*'], false)
    } else if (ts.isCallExpression(node) && node.expression.kind === Kind.ImportKeyword) {
      // (loaded when needed, so not part of a circle)
      if (ts.isStringLiteral(node.arguments[0])) add(node.arguments[0].text, ['*'], false)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return out
}

function findCircles () {
  const done = new Set()
  const path = []
  const visit = (file) => {
    const at = path.indexOf(file)
    if (at >= 0) {
      const circle = [...path.slice(at), file].map((f) => relative(join(ROOT, 'packages'), f))
      problem(file, 1, `imports itself in a circle: ${circle.join(' → ')}`)
      return
    }
    if (done.has(file)) return
    path.push(file)
    for (const i of imports.get(file) ?? []) if (i.value) visit(i.from)
    path.pop()
    done.add(file)
  }
  for (const s of sources) visit(s.file)
}

function findUnusedExports () {
  const used = new Map()
  for (const list of imports.values()) {
    for (const { from, names } of list) for (const n of names) used.set(from, (used.get(from) ?? new Set()).add(n))
  }
  // (the tests look at some things the rest of the code doesn't)
  const tests = ['server', 'web']
    .flatMap((p) => readdirSync(join(ROOT, 'packages', p, 'test')).map((f) => join(ROOT, 'packages', p, 'test', f)))
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
  for (const { file, ast } of sources) {
    const names = used.get(file) ?? new Set()
    if (names.has('*')) continue
    for (const s of ast.statements) {
      // A type that is only named in its own file says what a function takes or gives: fine
      if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue
      if (!s.modifiers?.some((m) => m.kind === Kind.ExportKeyword)) continue
      const own = ts.isVariableStatement(s) ? s.declarationList.declarations.map((d) => d.name) : [s.name]
      for (const n of own) {
        if (!n || !ts.isIdentifier(n) || names.has(n.text) || new RegExp(`\\b${n.text}\\b`).test(tests)) continue
        problem(file, ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1, `nobody else uses ${n.text}`)
      }
    }
  }
}
