import ts from "typescript"

// Follow SDK type references so an added event brings along its payload declaration.
export function sdkSurface(sources: string[], roots: string[]): string {
  const declarations = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>()
  for (const source of sources) {
    const file = ts.createSourceFile("sdk.ts", source, ts.ScriptTarget.Latest, true)
    for (const node of file.statements) {
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        declarations.set(node.name.text, node)
      }
    }
  }
  const seen = new Set<string>()
  const surface: string[] = []
  function include(name: string) {
    if (seen.has(name)) return
    const node = declarations.get(name)
    if (!node) throw new Error("Missing SDK declaration: " + name)
    seen.add(name)
    const visit = (child: ts.Node) => {
      if (ts.isTypeReferenceNode(child) || ts.isExpressionWithTypeArguments(child)) {
        const ref = ts.isTypeReferenceNode(child) ? child.typeName : child.expression
        if (declarations.has(ref.getText())) include(ref.getText())
      }
      ts.forEachChild(child, visit)
    }
    visit(node)
    surface.push(node.getText().replace(/\s+/g, " "))
  }
  roots.forEach(include)
  return surface.join("\n")
}
