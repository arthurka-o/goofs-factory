//! Starter files and slug helpers used by creation acceptance and candidate staging.

use std::collections::BTreeMap;

use super::error::GoofResult;
use super::manifest::AuthoringManifest;

/// Builds the starter source files of a new goof with the selected display name.
pub fn starter_files_for(goal: &str, id: &str, name: &str) -> GoofResult<BTreeMap<String, String>> {
    let id_json = serde_json::to_string(id)?;
    let name_json = serde_json::to_string(name)?;
    let manifest = AuthoringManifest {
        id: id.to_string(),
        name: name.to_string(),
        description: Some(goal.to_string()),
        version: Some("0.1.0".to_string()),
        author: Some("Goofs Factory".to_string()),
        license: Some("MIT".to_string()),
        provenance: None,
        entry: Some("logic.ts".to_string()),
        state: Some("state.ts".to_string()),
        controls: Some("controls.ts".to_string()),
        view: Some("view.tsx".to_string()),
        panel: Some("panel.tsx".to_string()),
        scenes: Vec::new(),
        permissions: Vec::new(),
        integrations: Vec::new(),
        extensions: Vec::new(),
        scenarios: vec!["logic.test.ts".to_string()],
    };
    let goof = serde_json::to_string_pretty(&manifest)?;
    let state = format!(
        "export type State = {{
  score: number;
  label: string;
  active: boolean;
}};

export const stateContract = {{
  id: {id_json},
  schema: {{
    type: \"object\",
    additionalProperties: false,
    required: [\"score\", \"label\", \"active\"],
    properties: {{
      score: {{ type: \"number\", minimum: 0 }},
      label: {{ type: \"string\", maxLength: 64 }},
      active: {{ type: \"boolean\" }},
    }},
  }},
}};
"
    );
    let controls = "export const controls = [
  { id: \"intensity\", label: \"Intensity\", kind: \"slider\", min: 0, max: 10, step: 1, default: 5 },
  { id: \"enabled\", label: \"Enabled\", kind: \"toggle\", default: true },
];
";
    let logic = format!(
        "import {{ defineGoof }} from \"@goofs/goof-sdk\";
import type {{ State }} from \"./state\";

export default defineGoof<State>({{
  name: {id_json},
  initialState: {{
    score: 0,
    label: \"idle\",
    active: false,
  }},
  async run(ctx) {{
    await ctx.setState({{ label: \"listening\" }});
    const event = await ctx.nextEvent();
    if (!event) {{
      await ctx.setState({{ label: \"idle\" }});
      return;
    }}
    await ctx.setState({{ score: ctx.state.score + 1, label: \"counting\", active: true }});
  }},
}});
"
    );
    let view = "import { Stack, Stat, Text } from \"@goofs/overlay-primitives\";

import type { State } from \"./state\";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction=\"column\" gap=\"sm\">
      <Text>{state.label}</Text>
      <Stat label=\"Score\" value={state.score} />
      <Text>{state.active ? \"active\" : \"idle\"}</Text>
    </Stack>
  );
}
"
    .to_string();
    let panel = format!(
        "import {{ ui }} from \"@goofs/goof-sdk/panel\";

export default function Panel() {{
  return (
    <ui.screen>
      <ui.column>
        <ui.text value={name_json} />
        <ui.stat label=\"Score\" bind=\"state.score\" />
        <ui.button label=\"Reset\" action=\"action.reset\" />
      </ui.column>
    </ui.screen>
  );
}}
"
    );
    let test = "export const scenarios = [
  {
    id: \"initial\",
    title: \"Initial state\",
    events: [],
  },
  {
    id: \"score-updates\",
    title: \"One chat event raises the score\",
    events: [{ kind: \"chat.message\", payload: { message: \"hello\" } }],
  },
];
";
    let mut files = BTreeMap::new();
    files.insert("goof.json".to_string(), goof);
    files.insert("state.ts".to_string(), state);
    files.insert("controls.ts".to_string(), controls.to_string());
    files.insert("logic.ts".to_string(), logic);
    files.insert("view.tsx".to_string(), view);
    files.insert("panel.tsx".to_string(), panel);
    files.insert("logic.test.ts".to_string(), test.to_string());
    Ok(files)
}

/// Derives a goof id from a goal.
pub fn slugify(goal: &str) -> String {
    let mut slug = String::new();
    for ch in goal.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() || !slug.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        format!("goof-{slug}").trim_end_matches('-').to_string()
    } else {
        slug
    }
}
