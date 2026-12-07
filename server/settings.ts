// carapa-mail MCP endpoint (direct-LLM connects here with the project's carapaMailToken).
// Container-name convention as with MCP_WHATSAPP_URL; override for any topology.
export const CARAPA_MAIL_MCP_URL =
  process.env.CARAPA_MAIL_MCP_URL || 'http://carapa-mail-carapamail-1:3477/mcp';
