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

// Project the real signatures; a renamed context member must fail generation.
export function focusedSurface(logic: string, mode: "private" | "speech" | "recording" | "display"): string {
  const file = ts.createSourceFile("logic.ts", logic, ts.ScriptTarget.Latest, true)
  const context = file.statements.find((n): n is ts.InterfaceDeclaration =>
    ts.isInterfaceDeclaration(n) && n.name.text === "GoofContext")
  if (!context) throw new Error("Missing SDK declaration: GoofContext")
  const keys = ["state", "controls", "setState", "nextEvent", "emit", "clock", "random"]
  const events = ["ControlEvent", "TimerEvent"]
  if (mode !== "private") events.push("ChatEvent")
  if (mode === "speech") keys.push("tts")
  if (mode === "recording") keys.push("audio")
  const members = keys.map(key => {
    const member = context.members.find(m => m.name?.getText() === key)
    if (!member) throw new Error("Missing GoofContext member: " + key)
    return member.getText()
  })
  const signature = logic.slice(context.getStart(), context.members.pos)
  const projection = `export type GoofEvent = ${events.join(" | ")};\n${signature}\n${members.join("\n")}\n}`
  return sdkSurface([logic, projection], ["GoofContext"])
}
