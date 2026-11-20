import { createParser, parseExpression, split, tokenize, type ASTNode, type LibraryJSONSchema } from '@openuidev/lang-core'
import { OPENUI_LIMITS, OPENUI_REGISTRY, OPENUI_ROOT, type ConversationLayout } from './document'
import { bindConversationLayout } from './layout'
import { validateSource, validateTree } from './validation'

const LEXEME = /(?:[ \t\r\n]+|#[^\r\n]*|\/\/[^\r\n]*|"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|[A-Za-z_][A-Za-z0-9_]*|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|[=(),\[\]])/y
const NEWLINE = tokenize('\n')[0].t
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

interface TemplateInput {
  source: string
  bindings: Record<string, string>
  samples: Record<string, unknown>[]
  catalog: { host_revision: string; root: string; schema: LibraryJSONSchema }
}

function literal(node: ASTNode): unknown {
  switch (node.k) {
    case 'Str':
    case 'Bool': return node.v
    case 'Num': if (Number.isFinite(node.v)) return node.v
      break
    case 'Null': return null
    case 'Arr': return node.els.map(literal)
  }
  throw new Error('openui_template_literal_required')
}

function expression(node: ASTNode): string {
  switch (node.k) {
    case 'Comp': if (!node.fn) return `${node.name}(${node.args.map(expression).join(', ')})`
      break
    case 'Arr': return `[${node.els.map(expression).join(', ')}]`
    case 'Ref': return node.n
    case 'Str':
    case 'Num':
    case 'Bool':
    case 'Null': return JSON.stringify(literal(node))
  }
  throw new Error('openui_template_expression_forbidden')
}

export function compileLayout({ source, bindings, samples, catalog }: TemplateInput): ConversationLayout {
  if (catalog.host_revision !== OPENUI_REGISTRY || catalog.root !== OPENUI_ROOT)
    throw new Error('openui_template_registry_invalid')
  validateSource(source)
  LEXEME.lastIndex = 0
  while (LEXEME.lastIndex < source.length)
    if (!LEXEME.test(source)) throw new Error('openui_template_syntax')

  const tokens = tokenize(source)
  const statements = split(tokens)
  if (statements.length > OPENUI_LIMITS.statements) throw new Error('openui_template_budget')
  const nodes = new Map<string, ASTNode>()
  for (const statement of statements) {
    if (nodes.has(statement.id) || RESERVED_NAMES.has(statement.id))
      throw new Error('openui_template_duplicate_or_reserved_name')
    nodes.set(statement.id, parseExpression(statement.tokens))
  }
  const canonical = Array.from(nodes, ([id, node]) => `${id} = ${expression(node)}`).join('\n')
  if (JSON.stringify(tokens.filter(token => token.t !== NEWLINE)) !==
      JSON.stringify(tokenize(canonical).filter(token => token.t !== NEWLINE)))
    throw new Error('openui_template_syntax')

  const root = nodes.get('root')
  if (root?.k !== 'Comp' || root.name !== OPENUI_ROOT || Object.hasOwn(bindings, 'root'))
    throw new Error('openui_root_required')
  for (const name of Object.keys(bindings)) {
    const placeholder = nodes.get(name)
    if (!placeholder) throw new Error('openui_template_binding_missing')
    literal(placeholder)
  }

  const used = new Set<string>()
  const registered = new Set(Object.keys(catalog.schema.properties ?? {}))
  let budget = OPENUI_LIMITS.items
  function resolve(node: ASTNode, depth: number, ancestors: ReadonlySet<string>): unknown {
    if (depth > OPENUI_LIMITS.depth || --budget < 0) throw new Error('openui_template_budget')
    if (node.k === 'Comp') {
      if (!registered.has(node.name)) throw new Error('openui_template_component_unknown')
      return { component: node.name, args: node.args.map(arg => resolve(arg, depth + 1, ancestors)) }
    }
    if (node.k === 'Arr') return node.els.map(item => resolve(item, depth + 1, ancestors))
    if (node.k === 'Ref') {
      const target = nodes.get(node.n)
      if (!target || ancestors.has(node.n)) throw new Error('openui_template_reference_invalid')
      if (Object.hasOwn(bindings, node.n)) {
        used.add(node.n)
        return { field: bindings[node.n] }
      }
      return resolve(target, depth, new Set([...ancestors, node.n]))
    }
    return literal(node)
  }

  const layout = resolve(root, 0, new Set(['root'])) as ConversationLayout
  if (used.size !== Object.keys(bindings).length) throw new Error('openui_template_binding_unused')
  function validateProgram(program: string): void {
    validateSource(program)
    const parsed = createParser(catalog.schema, OPENUI_ROOT).parse(program)
    if (!parsed.root || parsed.rootExpression || parsed.meta.incomplete || parsed.meta.errors.length ||
        parsed.meta.unresolved.length || parsed.meta.orphaned.length ||
        parsed.queryStatements.length || parsed.mutationStatements.length)
      throw new Error('openui_template_registry_validation')
    validateTree(parsed.root, [...registered])
  }
  validateProgram(canonical)
  for (const data of samples) validateProgram(bindConversationLayout(layout, data, [...registered]).source)
  return layout
}
