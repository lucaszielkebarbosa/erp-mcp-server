#!/usr/bin/env node
// erp-mcp-server — entry point.
// Servidor stdio que expõe o CRM, financeiro, marketing e WhatsApp do ERP
// como tools para o Claude. Autentica com a conta configurada e herda o RLS.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { ErpClient } from './client.js';
import { loadSchemaOverrides } from './schema.js';
import { registerCrmTools } from './tools/crm.js';
import { registerSalesTools } from './tools/sales.js';
import { registerFinancialTools } from './tools/financial.js';
import { registerMarketingTools } from './tools/marketing.js';
import { registerWhatsappTools } from './tools/whatsapp.js';

/** Carrega .env do diretório do projeto sem dependência externa. */
function loadDotEnv(): void {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const envPath = join(here, '..', '.env');
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {
    /* sem .env — usa o env do processo (config do MCP) */
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  loadSchemaOverrides(process.env.ERP_SCHEMA_FILE);

  // Sem URL padrão de propósito: o servidor nunca aponta para um ambiente
  // que o operador não configurou explicitamente.
  const client = new ErpClient(
    process.env.ERP_BASE_URL ?? '',
    process.env.ERP_EMAIL ?? '',
    process.env.ERP_PASSWORD ?? '',
    process.env.ERP_SESSION_COOKIE || 'session',
  );

  // Escrita (criar lead, nota, enviar WhatsApp) é opt-in.
  const allowWrites = process.env.ERP_ENABLE_WRITES === 'true';

  const server = new McpServer({
    name: 'erp-mcp-server',
    version: '1.0.0',
  });

  registerCrmTools(server, client, allowWrites);
  registerSalesTools(server, client);
  registerFinancialTools(server, client);
  registerMarketingTools(server, client);
  registerWhatsappTools(server, client, allowWrites);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`erp-mcp-server rodando (stdio) · escrita ${allowWrites ? 'HABILITADA' : 'desabilitada'}`);
}

main().catch((err) => {
  console.error('Falha ao iniciar o MCP:', err);
  process.exit(1);
});
