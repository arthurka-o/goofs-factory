const SECRET_KEY = /(token|secret|password|passphrase|authorization|cookie|capability|ticket|api_?key|private_?key|device_?code|client_?secret|lastspokenbody|lastchatbody|spokenbody|chatbody|chattext|ttstext|speechtext|prompttext|promptbody|dashboardprompt|composertext)/i;
const PROMPT_KEY = /^(prompt|prompt_?text|prompt_?body)$/i;
const ENV_SECRET_KEY = /KEY|TOKEN|SECRET|PASSWORD|CAPABILITY|TICKET|AUTH|COOKIE/i;
const HEX_CAPABILITY = /\b[0-9a-fA-F]{48}\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi;
const HEADER_SECRET = /\b((?:proxy-)?authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*:\s*[^\r\n]+/gi;
const URL_SECRET = /([?&](?:key|ticket|code|token|access_token|refresh_token)=)[^&\s"'<>]+/gi;

export function redactText(value, secrets = []) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 6) continue;
    text = text.split(secret).join("<redacted>");
  }
  return text
    .replace(HEX_CAPABILITY, "<redacted>")
    .replace(HEADER_SECRET, "$1: <redacted>")
    .replace(BEARER, "Bearer <redacted>")
    .replace(URL_SECRET, "$1<redacted>");
}

export function redactHeaders(headers, secrets = []) {
  const out = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (/^(?:proxy-)?authorization$|^cookie$|^set-cookie$|^x-api-key$|^x-auth-token$/i.test(key)) {
      out[key] = "<redacted>";
    } else {
      out[key] = typeof value === "string" ? redactText(value, secrets) : value;
    }
  }
  return out;
}

export function redactValue(value, secrets = [], key = "") {
  if (key && (SECRET_KEY.test(key) || PROMPT_KEY.test(key))) {
    if (typeof value !== "boolean" && typeof value !== "number" && value !== null && value !== undefined) return "<redacted>";
  }
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, secrets));
  if (value && typeof value === "object") {
    const out = {};
    for (const [entryKey, entryValue] of Object.entries(value)) {
      out[entryKey] = redactValue(entryValue, secrets, entryKey);
    }
    return out;
  }
  return value;
}

export function redactEnv(env) {
  const out = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    out[key] = ENV_SECRET_KEY.test(key) ? "<redacted>" : value;
  }
  return out;
}

export function serviceSecrets(service) {
  const secrets = [];
  if (!service || typeof service !== "object") return secrets;
  for (const key of ["install_capability", "installCapability", "ticket_secret", "ticketSecret"]) {
    if (typeof service[key] === "string" && service[key].length >= 6) secrets.push(service[key]);
  }
  if (service.instances && typeof service.instances === "object") {
    for (const value of Object.values(service.instances)) {
      if (typeof value === "string" && value.length >= 6) secrets.push(value);
    }
  }
  return Array.from(new Set(secrets));
}
