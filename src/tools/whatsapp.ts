// Tools de WhatsApp: listar conversas recentes e enviar mensagem numa conversa.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TABLES, route } from '../schema.js';
import type { ErpClient } from '../client.js';
import { datetime } from '../format.js';
import { formatArg, handle, READ_ONLY, sanitizeSearch, WRITE } from './_shared.js';

interface Conversation {
  id: string;
  contact_name: string | null;
  wa_phone: string;
  last_message_preview: string | null;
  last_message_at: string | null;
  instance_name: string | null;
}

export function registerWhatsappTools(server: McpServer, client: ErpClient, allowWrites: boolean): void {
  server.registerTool(
    'whatsapp_recent',
    {
      title: 'Conversas recentes (WhatsApp)',
      description:
        'Últimas conversas de WhatsApp da empresa, mais recentes primeiro. Devolve o id de cada conversa, ' +
        'necessário para responder com whatsapp_send.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).default(15).describe('Máximo de conversas.'),
        search: z.string().optional().describe('Filtra por nome do contato ou telefone (parcial).'),
        ...formatArg,
      },
      annotations: READ_ONLY,
    },
    handle(async ({ limit, search, format }) => {
      const q = search ? sanitizeSearch(search) : '';
      const orGroups = q ? [`contact_name.ilike.%${q}%,wa_phone.ilike.%${q}%`] : undefined;
      const rows = await client.query<Conversation>({
        table: TABLES.conversations,
        action: 'select',
        columns: 'id, contact_name, wa_phone, last_message_preview, last_message_at, instance_name',
        orGroups,
        order: [{ col: 'last_message_at', ascending: false, nullsFirst: false }],
        limit,
      });

      if (format === 'json') return JSON.stringify({ items: rows, count: rows.length }, null, 2);

      if (!rows.length) return 'Nenhuma conversa de WhatsApp encontrada.';
      const lines = [`# Conversas recentes (${rows.length})`, ''];
      for (const c of rows) {
        const who = c.contact_name || c.wa_phone;
        lines.push(
          `- **${who}** — ${c.last_message_preview ?? '(sem prévia)'}\n  ` +
            `id: \`${c.id}\` · ${c.wa_phone} · ${datetime(c.last_message_at)}`,
        );
      }
      return lines.join('\n');
    }),
  );

  // Tool de escrita só existe quando ERP_ENABLE_WRITES=true.
  if (!allowWrites) return;

  server.registerTool(
    'whatsapp_send',
    {
      title: 'Enviar WhatsApp',
      description:
        'Envia uma mensagem de texto numa conversa de WhatsApp existente. Use whatsapp_recent para obter o ' +
        'conversation_id. AÇÃO EXTERNA: envia de verdade para o cliente.',
      inputSchema: {
        conversation_id: z.string().min(1).describe('ID da conversa (de whatsapp_recent).'),
        body: z.string().min(1).max(4000).describe('Texto da mensagem a enviar.'),
      },
      annotations: WRITE,
    },
    handle(async ({ conversation_id, body }) => {
      const res = await client.postJson<{ ok?: boolean; error?: string; waMessageId?: string | null }>(
        route('whatsappSend'),
        { convId: conversation_id, body },
      );
      if (res.ok === false || res.error) {
        return `Falha ao enviar: ${res.error ?? 'erro desconhecido'}`;
      }
      return `✅ Mensagem enviada${res.waMessageId ? ` (id ${res.waMessageId})` : ''}.`;
    }),
  );
}
