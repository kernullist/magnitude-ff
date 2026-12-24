import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import { korean, koreanParts, serviceKorean } from "@magnitudedev/client-common/i18n/korean"

const root = resolve(import.meta.dirname, "../..")
const sources = ["web/src", "desktop/src", "packages/client-common/src"].flatMap((directory) =>
  readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .map((path) => join(root, directory, path))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$|test-support|[\\/](?:fixtures|korean)[\\/]|fake-acn/.test(path)))
  .map((path) => ({ path: relative(root, path).split("\\").join("/"), file: ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS) }))

const walk = (node: ts.Node, visit: (node: ts.Node) => void): void => { visit(node); ts.forEachChild(node, (child) => walk(child, visit)) }
const at = (path: string, file: ts.SourceFile, node: ts.Node, text: string) => `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text.trim().replace(/\s+/g, " ").slice(0, 90)}`
const translates = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["t", "rich", "messageParts"].includes(node.expression.text)
/** The literal texts an expression may turn out to be. */
const literals = (node: ts.Expression): ReadonlyArray<ts.StringLiteralLike | ts.TemplateExpression> => {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return [node]
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return literals(node.expression)
  if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)]
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.PlusToken].includes(node.operatorToken.kind)) return [...literals(node.left), ...literals(node.right)]
  return []
}

/** Names of things, which read the same in every language, and examples to type as they are. */
const NAMES = new Set([
  "Magnitude", "Hugging Face", "GitHub", "Tailscale", "Claude Code", "Oh My Pi", "LM Studio", "Liquid AI", "Mistral AI", "Thinking Machines Lab", "Apple Silicon", "DFlash 2", "PCIe P2P", "GB", "English", "한국어", "GPU", "CPU", "RAM", "VRAM", "SSD", "MoE", "MTP", "API",
])
/** What the desktop app only logs or hands to programs. */
const DIAGNOSTIC = new Set([
  "Not found", "Failed to send desktop RPC request", "Magnitude couldn’t ask for permission.",
  "Launch at login is disabled in this development or test build. Install Magnitude to enable it.",
  "The Windows update publisher is missing.", "An application update is being installed.", "Completing the prepared application update.",
  "Magnitude could not register its tray icon.", "Magnitude could not update its tray menu.",
])
const DIAGNOSTIC_CAUSE = /^Could not (?:read|change|inspect initial|initialize) login startup:\s*$/
/** What only the command line shows, which speaks English. */
const COMMAND_LINE = new Set([
  "Optimization pending", "One-time setup for this device runs when no model is loaded.",
  "Stopped because your computer ran low on memory", "Requires access on Hugging Face", "Finding drafter…",
])
const COMMAND_LINE_FACTS = /^(?:Experts|Expert floor|Speed at the floor|N-gram table|Cold experts|Last resize|Prompt group places)/
/** Where text is shown: these attributes and properties hold nothing else. */
const SHOWN = new Set(["title", "description", "label", "ariaLabel", "aria-label", "aria-description", "alt", "placeholder", "hint", "actionLabel", "confirmLabel", "message", "detail", "tooltip"])
const words = (node: ts.StringLiteralLike | ts.TemplateExpression) => ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ") : node.text
/** A sentence or a phrase, wherever it is written; what is only logged or thrown as a defect is for developers. */
const SENTENCE = /^[A-Z“][\w’'-]*[,:]?(?: [^\s]+)+$|^[A-Z][\w’' -]*…$/
const forDevelopers = (node: ts.Node): boolean => {
  for (let parent: ts.Node = node.parent; !ts.isSourceFile(parent) && !ts.isStatement(parent); parent = parent.parent) {
    if (translates(parent)) return true
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && /^(?:console\.|Effect\.(?:log|die|annotate|withSpan)|(?:Type|Range)?Error$|Cause\.|Schema\.)/.test(parent.expression.getText())) return true
    if (ts.isImportDeclaration(parent) || ts.isLiteralTypeNode(parent) || ts.isJsxAttribute(parent) && /class/i.test(parent.name.getText())) return true
  }
  return ts.isImportDeclaration(node.parent)
}
/** Kept as data by its English, and translated where it is shown. */
const translatedElsewhere = (text: string) => Object.hasOwn(korean, text) || Object.hasOwn(serviceKorean, text)
const readsAsText = (text: string) => /[A-Za-z]{2}/.test(text) && !NAMES.has(text.trim()) && !COMMAND_LINE.has(text) && !COMMAND_LINE_FACTS.test(text) && !DIAGNOSTIC.has(text) && !DIAGNOSTIC_CAUSE.test(text) && !Object.hasOwn(serviceKorean, text)

describe("the app's own text", () => {
  it("is all translated where it is shown", () => {
    const found = new Set<string>()
    for (const { path, file } of sources) walk(file, (node) => {
      if (ts.isJsxText(node)) { if (readsAsText(node.text)) found.add(at(path, file, node, node.text)); return }
      const shown = ts.isJsxExpression(node) && node.expression !== undefined && !ts.isJsxAttribute(node.parent) ? node.expression
        : ts.isJsxAttribute(node) && SHOWN.has(node.name.getText()) && node.initializer !== undefined ? (ts.isJsxExpression(node.initializer) ? node.initializer.expression : ts.isStringLiteral(node.initializer) ? node.initializer : undefined)
        : ts.isPropertyAssignment(node) && SHOWN.has(node.name.getText().replace(/["']/g, "")) ? node.initializer
        : (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && SENTENCE.test(words(node).trim()) && !forDevelopers(node) && !translatedElsewhere(words(node)) ? node
        : undefined
      if (shown === undefined) return
      for (const literal of literals(shown)) if (readsAsText(words(literal))) found.add(at(path, file, literal, words(literal)))
    })
    expect([...found]).toEqual([])
  })

  it("is written while it is shown, never while a module loads, when the language isn't known", () => {
    const early: string[] = []
    for (const { path, file } of sources) walk(file, (node) => {
      if (!translates(node)) return
      for (let parent: ts.Node = node.parent; ; parent = parent.parent) {
        if (ts.isFunctionLike(parent)) return
        if (ts.isSourceFile(parent)) { early.push(at(path, file, node, node.getText())); return }
      }
    })
    expect(early).toEqual([])
  })

  it("has a Korean text for each English one, with the same values, and none left over", () => {
    const used = new Set<string>()
    for (const { file } of sources) walk(file, (node) => { if (ts.isStringLiteralLike(node) && Object.hasOwn(korean, node.text)) used.add(node.text) })
    expect(Object.keys(korean).filter((message) => !used.has(message))).toEqual([])

    const values = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort()
    expect(Object.entries(korean).filter(([english, translated]) => values(english).join() !== values(translated).join()).map(([english]) => english)).toEqual([])
    const parts = Object.values(koreanParts).flatMap((part) => Object.keys(part))
    expect(parts.filter((message, index) => parts.indexOf(message) !== index)).toEqual([])
  })
})
