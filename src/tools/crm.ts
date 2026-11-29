// Tools de CRM: funil, leads, detalhes, criação e notas.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TABLES, route } from '../schema.js';
import type { ErpClient } from '../client.js';
import { brl, num, date, datetime } from '../format.js';
import { formatArg, handle, READ_ONLY, sanitizeSearch, WRITE } from './_shared.js';

interface LeadRow {
  id: string;
  nome: string;
  empresa: string | null;
  valor: number | null;
  stage: string;
  pipeline: string;
  owner_id: string | null;
  owner_name: string | null;
  origem: string | null;
  email: string | null;
  telefone: string | null;
  payment_status: string | null;
  inadimplente: boolean | null;
  cobranca_note: string | null;
  recontato: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export function registerCrmTools(server: McpServer, client: ErpClient, allowWrites: boolean): void {
  // ── Visão do funil ─────────────────────────────────────────────────────────
  server.registerTool(
    'crm_pipeline_overview',
    {
      title: 'Visão do funil (CRM)',
      description:
        'Resumo do funil de um pipeline: número de leads e valor total por fase, mais o total geral. ' +
        'Pipelines: comercial (padrão), marketing, cs, financeiro.',
      inputSchema: {
        pipeline: z
          .enum(['comercial', 'marketing', 'cs', 'financeiro'])
          .default('comercial')
          .describe('Qual funil resumir.'),
        ...formatArg,
      },
      annotations: READ_ONLY,
    },
    handle(async ({ pipeline, format }) => {
      const rows = await client.query<Pick<LeadRow, 'stage' | 'valor'>>({
        table: TABLES.leads,
        action: 'select',
        columns: 'stage, valor',
        filters: [{ col: 'pipeline', op: 'eq', value: pipeline }],
        limit: 5000,
      });

      const byStage = new Map<string, { count: number; valor: number }>();
      let totalCount = 0;
      let totalValor = 0;
      for (const r of rows) {
        const cur = byStage.get(r.stage) ?? { count: 0, valor: 0 };
        cur.count += 1;
        cur.valor += Number(r.valor ?? 0);
        byStage.set(r.stage, cur);
        totalCount += 1;
        totalValor += Number(r.valor ?? 0);
      }

      // Ordena as fases pela configuração da empresa, quando disponível.
      let order: string[] = [];
      try {
        const stages = await client.getJson<Record<string, string[]>>(route('crmStages'));
        order = stages[pipeline] ?? [];
      } catch {
        /* usa a ordem de descoberta se o endpoint falhar */
      }
      const stages = [...byStage.keys()].sort((a, b) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        if (ia === -1 && ib === -1) return a.localeCompare(b);
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });

      if (format === 'json') {
        return JSON.stringify(
          {
            pipeline,
            stages: stages.map((s) => ({ stage: s, ...byStage.get(s)! })),
            total: { count: totalCount, valor: totalValor },
          },
          null,
          2,
        );
      }

      const lines = [`# Funil ${pipeline}`, '', '| Fase | Leads | Valor |', '|---|---:|---:|'];
      for (const s of stages) {
        const v = byStage.get(s)!;
        lines.push(`| ${s} | ${num(v.count)} | ${brl(v.valor)} |`);
      }
      lines.push(`| **Total** | **${num(totalCount)}** | **${brl(totalValor)}** |`);
      return lines.join('\n');
    }),
  );

  // ── Lista de leads ─────────────────────────────────────────────────────────
  server.registerTool(
    'crm_list_leads',
    {
      title: 'Listar leads (CRM)',
      description:
        'Lista leads com filtros (pipeline, fase, dono, inadimplência, busca por nome/empresa). ' +
        'Ordenado do mais recente. Paginação por cursor: passe before_created_at com o valor do próximo cursor.',
      inputSchema: {
        pipeline: z.enum(['comercial', 'marketing', 'cs', 'financeiro']).optional()
          .describe('Filtra por pipeline.'),
        stage: z.string().optional().describe('Filtra por fase exata (ex: "Proposta").'),
        owner_name: z.string().optional().describe('Filtra por nome do dono/vendedor (parcial).'),
        only_overdue: z.boolean().default(false).describe('Apenas leads inadimplentes.'),
        search: z.string().optional().describe('Busca em nome e empresa (parcial).'),
        limit: z.number().int().min(1).max(100).default(20).describe('Máximo de leads.'),
        before_created_at: z.string().optional()
          .describe('Cursor: retorna leads criados antes deste ISO (para próxima página).'),
        ...formatArg,
      },
      annotations: READ_ONLY,
    },
    handle(async ({ pipeline, stage, owner_name, only_overdue, search, limit, before_created_at, format }) => {
      const filters = [];
      if (pipeline) filters.push({ col: 'pipeline', op: 'eq' as const, value: pipeline });
      if (stage) filters.push({ col: 'stage', op: 'eq' as const, value: stage });
      if (owner_name) filters.push({ col: 'owner_name', op: 'ilike' as const, value: `%${sanitizeSearch(owner_name)}%` });
      if (only_overdue) filters.push({ col: 'inadimplente', op: 'is' as const, value: true });
      if (before_created_at) filters.push({ col: 'created_at', op: 'lt' as const, value: before_created_at });

      const q = search ? sanitizeSearch(search) : '';
      const orGroups = q ? [`nome.ilike.%${q}%,empresa.ilike.%${q}%`] : undefined;

      const rows = await client.query<LeadRow>({
        table: TABLES.leads,
        action: 'select',
        columns: 'id, nome, empresa, valor, stage, pipeline, owner_name, telefone, email, inadimplente, created_at',
        filters,
        orGroups,
        order: [{ col: 'created_at', ascending: false }],
        limit,
      });

      const nextCursor = rows.length === limit ? rows[rows.length - 1]!.created_at : null;

      if (format === 'json') {
        return JSON.stringify(
          { items: rows, has_more: Boolean(nextCursor), next_before_created_at: nextCursor, count: rows.length },
          null,
          2,
        );
      }

      if (rows.length === 0) return 'Nenhum lead encontrado com esses filtros.';
      const lines = [`# Leads (${rows.length})`, ''];
      for (const l of rows) {
        const flags = l.inadimplente ? ' ⚠️ inadimplente' : '';
        const emp = l.empresa ? ` · ${l.empresa}` : '';
        lines.push(
          `- **${l.nome}**${emp} — ${brl(l.valor)} · ${l.stage} (${l.pipeline})${flags}\n  ` +
            `id: \`${l.id}\`${l.telefone ? ` · ${l.telefone}` : ''} · criado ${date(l.created_at)}`,
        );
      }
      if (nextCursor) lines.push(`\n*Mais leads disponíveis. Próxima página: before_created_at=\`${nextCursor}\`*`);
      return lines.join('\n');
    }),
  );

  // ── Detalhes de um lead ────────────────────────────────────────────────────
  server.registerTool(
    'crm_lead_details',
    {
      title: 'Detalhes do lead (CRM)',
      description: 'Todos os campos de um lead + histórico de atividades + parcelas de pagamento.',
      inputSchema: {
        lead_id: z.string().min(1).describe('ID do lead (uuid).'),
        ...formatArg,
      },
      annotations: READ_ONLY,
    },
    handle(async ({ lead_id, format }) => {
      const lead = await client.queryOne<LeadRow>({
        table: TABLES.leads,
        action: 'select',
        columns: '*',
        filters: [{ col: 'id', op: 'eq', value: lead_id }],
        single: 'maybe',
      });
      if (!lead) return `Lead \`${lead_id}\` não encontrado.`;

      const installments = await client.query<{
        numero: number; valor: number; vencimento: string; status: string; paid_at: string | null;
      }>({
        table: TABLES.leadInstallments,
        action: 'select',
        columns: 'numero, valor, vencimento, status, paid_at',
        filters: [{ col: 'lead_id', op: 'eq', value: lead_id }],
        order: [{ col: 'numero', ascending: true }],
        limit: 100,
      });

      let activities: { type: string; userName: string | null; data: Record<string, unknown> | null; createdAt: string }[] = [];
      try {
        const resp = await client.getJson<{ activities: typeof activities }>(
          route('leadActivities', lead_id),
        );
        activities = resp.activities ?? [];
      } catch {
        /* atividades são complementares */
      }

      if (format === 'json') {
        return JSON.stringify({ lead, installments, activities }, null, 2);
      }

      const lines = [
        `# ${lead.nome}${lead.empresa ? ` · ${lead.empresa}` : ''}`,
        '',
        `- Valor: **${brl(lead.valor)}** · Fase: **${lead.stage}** (${lead.pipeline})`,
        `- Dono: ${lead.owner_name ?? '—'} · Origem: ${lead.origem ?? '—'}`,
        `- Contato: ${lead.telefone ?? '—'}${lead.email ? ` · ${lead.email}` : ''}`,
        `- Pagamento: ${lead.payment_status ?? '—'}${lead.inadimplente ? ' · ⚠️ INADIMPLENTE' : ''}`,
        lead.cobranca_note ? `- Nota de cobrança: ${lead.cobranca_note}` : '',
        `- Criado ${date(lead.created_at)}${lead.closed_at ? ` · Fechado ${date(lead.closed_at)}` : ''}`,
      ].filter(Boolean);

      if (installments.length) {
        lines.push('', '## Parcelas', '| # | Valor | Vencimento | Status |', '|---:|---:|---|---|');
        for (const p of installments) {
          lines.push(`| ${p.numero} | ${brl(p.valor)} | ${date(p.vencimento)} | ${p.status} |`);
        }
      }
      if (activities.length) {
        lines.push('', '## Atividades (recentes)');
        for (const a of activities.slice(0, 15)) {
          const text = a.data && typeof a.data.text === 'string' ? ` — ${a.data.text}` : '';
          lines.push(`- ${datetime(a.createdAt)} · ${a.type}${a.userName ? ` (${a.userName})` : ''}${text}`);
        }
      }
      return lines.join('\n');
    }),
  );

  // Tools de escrita só existem quando ERP_ENABLE_WRITES=true.
  if (!allowWrites) return;

  // ── Criar lead ─────────────────────────────────────────────────────────────
  server.registerTool(
    'crm_create_lead',
    {
      title: 'Criar lead (CRM)',
      description:
        'Cria um novo lead no CRM. A empresa e o dono são preenchidos automaticamente pela conta logada. ' +
        'Escreve dados reais no ERP.',
      inputSchema: {
        nome: z.string().min(1).describe('Nome do contato/lead.'),
        empresa: z.string().default('').describe('Empresa do lead.'),
        valor: z.number().min(0).default(0).describe('Valor potencial em BRL.'),
        telefone: z.string().optional().describe('Telefone/WhatsApp.'),
        email: z.string().optional().describe('E-mail.'),
        stage: z.string().default('Prospect').describe('Fase inicial (padrão: Prospect).'),
        pipeline: z.enum(['comercial', 'marketing', 'cs', 'financeiro']).default('comercial'),
        origem: z.string().optional().describe('Origem do lead (ex: Indicação, Instagram).'),
      },
      annotations: WRITE,
    },
    handle(async ({ nome, empresa, valor, telefone, email, stage, pipeline, origem }) => {
      const me = await client.me();
      const created = await client.query<LeadRow>({
        table: TABLES.leads,
        action: 'insert',
        values: {
          company_id: me.companyId,
          owner_id: me.userId,
          owner_name: me.name,
          nome,
          empresa,
          valor,
          stage,
          pipeline,
          telefone: telefone ?? null,
          email: email ?? null,
          origem: origem ?? null,
        },
        returning: true,
        single: 'one',
      });
      const lead = created[0];
      return lead
        ? `✅ Lead criado: **${lead.nome}** (${brl(lead.valor)} · ${lead.stage}/${lead.pipeline})\nid: \`${lead.id}\``
        : '✅ Lead criado.';
    }),
  );

  // ── Adicionar nota ─────────────────────────────────────────────────────────
  server.registerTool(
    'crm_add_note',
    {
      title: 'Adicionar nota ao lead (CRM)',
      description: 'Registra uma nota/atividade manual no histórico de um lead. Escreve dados reais.',
      inputSchema: {
        lead_id: z.string().min(1).describe('ID do lead (uuid).'),
        note: z.string().min(1).describe('Texto da nota.'),
      },
      annotations: WRITE,
    },
    handle(async ({ lead_id, note }) => {
      await client.postJson(route('leadActivities', lead_id), { note });
      return `✅ Nota adicionada ao lead \`${lead_id}\`.`;
    }),
  );
}
