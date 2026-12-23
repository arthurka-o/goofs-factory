import ts from "typescript";

import type { JsonValue } from "./canonical";

export interface EvalContext {
  consts: Map<string, ts.Expression>;
  depth: number;
}

export function parseSource(file: string, text: string, kind: "ts" | "tsx" = "ts"): ts.SourceFile {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.ES2022,
    true,
    kind === "tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

export function collectModuleConsts(sf: ts.SourceFile): Map<string, ts.Expression> {
  const consts = new Map<string, ts.Expression>();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    if (!isConst) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      if (!declaration.initializer) continue;
      consts.set(declaration.name.text, declaration.initializer);
    }
  }
  return consts;
}

export interface DefaultExport {
  expression?: ts.Expression;
  fn?: ts.FunctionLikeDeclaration;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);
}

export function getDefaultExport(sf: ts.SourceFile): DefaultExport | undefined {
  for (const statement of sf.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      return { expression: statement.expression };
    }
    if (ts.isFunctionDeclaration(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return { fn: statement };
    }
    if (ts.isClassDeclaration(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return {};
    }
    if (ts.isVariableStatement(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        const declaration = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name));
        if (declaration?.initializer) return { expression: declaration.initializer };
      }
    }
  }
  return undefined;
}

export function getNamedExport(sf: ts.SourceFile, name: string): ts.Expression | undefined {
  const locals = new Map<string, ts.Expression>();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        locals.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  for (const statement of sf.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    if (exported && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer) {
          return declaration.initializer;
        }
      }
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        if (element.name.text !== name) continue;
        const local = element.propertyName?.text ?? element.name.text;
        const localExpression = locals.get(local);
        if (localExpression) return localExpression;
      }
    }
  }
  return undefined;
}

export function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isAsExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isTypeAssertionExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isNonNullExpression(current)) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

const MAX_EVAL_DEPTH = 32;

export function evaluateJson(node: ts.Expression, context: EvalContext): JsonValue | undefined {
  if (context.depth > MAX_EVAL_DEPTH) return undefined;
  const current = unwrapExpression(node);
  const child: EvalContext = { consts: context.consts, depth: context.depth + 1 };

  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) return current.text;
  if (ts.isNumericLiteral(current)) return Number(current.text);
  if (current.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (current.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (current.kind === ts.SyntaxKind.NullKeyword) return null;

  if (ts.isPrefixUnaryExpression(current)) {
    const operand = evaluateJson(current.operand, child);
    if (typeof operand !== "number") return undefined;
    if (current.operator === ts.SyntaxKind.MinusToken) return -operand;
    if (current.operator === ts.SyntaxKind.PlusToken) return operand;
    return undefined;
  }

  if (ts.isArrayLiteralExpression(current)) {
    const out: JsonValue[] = [];
    for (const element of current.elements) {
      if (ts.isSpreadElement(element)) return undefined;
      const value = evaluateJson(element, child);
      if (value === undefined) return undefined;
      out.push(value);
    }
    return out;
  }

  if (ts.isObjectLiteralExpression(current)) {
    const out: Record<string, JsonValue> = {};
    for (const property of current.properties) {
      if (ts.isPropertyAssignment(property)) {
        const key = propertyName(property.name);
        if (key === undefined) return undefined;
        const value = evaluateJson(property.initializer, child);
        if (value === undefined) return undefined;
        out[key] = value;
        continue;
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        const value = evaluateJson(property.name, child);
        if (value === undefined) return undefined;
        out[property.name.text] = value;
        continue;
      }
      return undefined;
    }
    return out;
  }

  if (ts.isIdentifier(current)) {
    if (current.text === "undefined") return undefined;
    const initializer = context.consts.get(current.text);
    if (!initializer) return undefined;
    return evaluateJson(initializer, child);
  }

  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
    const base = evaluateJson(current.expression, child);
    if (base && typeof base === "object" && !Array.isArray(base)) {
      const value = (base as Record<string, JsonValue>)[current.name.text];
      return value === undefined ? undefined : value;
    }
    return undefined;
  }

  return undefined;
}

export function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const literal = ts.isStringLiteral(name.expression) ? name.expression.text : undefined;
    return literal;
  }
  return undefined;
}

export function positionOf(node: ts.Node): { line: number; column: number } {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: line + 1, column: character + 1 };
}
