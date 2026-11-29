// Tool de desempenho comercial por vendedor (meta vs realizado no mês).
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TABLES, route } from '../schema.js';
import type { ErpClient } from '../client.js';
import { brl, num, currentYearMonth } from '../format.js';
import { formatArg, handle, READ_ONLY } from './_shared.js';

const TERMINAL = new Set(['Fechado', 'Perdido']);
const WON = 'Fechado';

interface SellerAgg {
  ownerId: string;
  ownerName: string;
  leadsAtivos: number;
  valorPipeline: number;
  fechadosMes: number;
  valorFechadoMes: number;
  meta: number;
}

export function registerSalesTools(server: McpServer, client: ErpClient): void {
  server.registerTool(
    'sales_performance',
    {
      title: 'Desempenho comercial por vendedor',
      description:
        'Por vendedor no pipeline comercial: leads ativos e valor em aberto, vendas fechadas no mês e valor, ' +
        'meta de faturamento (se cadastrada) e % atingido. Padrão: mês atual.',
      inputSchema: {
        year: z.number().int().min(2020).max(2100).optional().describe('Ano (padrão: atual).'),
        month: z.number().int().min(1).max(12).optional().describe('Mês 1–12 (padrão: atual).'),
        ...formatArg,
      },
      annotations: READ_ONLY,
    },
    handle(async ({ year, month, format }) => {
      const cur = currentYearMonth();
      const y = year ?? cur.year;
      const m = month ?? cur.month;
      const monthPrefix = `${y}-${String(m).padStart(2, '0')}`;

      const leads = await client.query<{
        owner_id: string | null; owner_name: string | null; stage: string; valor: number | null; closed_at: string | null;
      }>({
        table: TABLES.leads,
        action: 'select',
        columns: 'owner_id, owner_name, stage, valor, closed_at',
        filters: [{ col: 'pipeline', op: 'eq', value: 'comercial' }],
        limit: 5000,
      });

      // Metas do mês (seller_targets).
      const targets = new Map<string, number>();
      try {
        const resp = await client.getJson<{ targets: { user_id: string; faturamento_target: number | null }[] }>(
          `${route('salesTargets')}?year=${y}&month=${m}`,
        );
        for (const t of resp.targets ?? []) {
          if (t.faturamento_target != null) targets.set(t.user_id, Number(t.faturamento_target));
        }
      } catch {
        /* metas são opcionais */
      }

      const agg = new Map<string, SellerAgg>();
      const keyOf = (id: string | null, name: string | null) => id ?? name ?? 'sem-dono';
      for (const l of leads) {
        const key = keyOf(l.owner_id, l.owner_name);
        const s =
          agg.get(key) ??
          {
            ownerId: l.owner_id ?? '',
            ownerName: l.owner_name ?? 'Sem dono',
            leadsAtivos: 0, valorPipeline: 0, fechadosMes: 0, valorFechadoMes: 0,
            meta: l.owner_id ? targets.get(l.owner_id) ?? 0 : 0,
          };
        const valor = Number(l.valor ?? 0);
        const wonThisMonth = l.stage === WON && (l.closed_at ?? '').startsWith(monthPrefix);
        if (wonThisMonth) {
          s.fechadosMes += 1;
          s.valorFechadoMes += valor;
        }
        if (!TERMINAL.has(l.stage)) {
          s.leadsAtivos += 1;
          s.valorPipeline += valor;
        }
        agg.set(key, s);
      }

      const sellers = [...agg.values()].sort((a, b) => b.valorFechadoMes - a.valorFechadoMes);

      if (format === 'json') {
        return JSON.stringify(
          {
            period: { year: y, month: m },
            sellers: sellers.map((s) => ({
              ...s,
              metaPct: s.meta > 0 ? Math.round((s.valorFechadoMes / s.meta) * 100) : null,
            })),
          },
          null,
          2,
        );
      }

      if (sellers.length === 0) return `Sem dados comerciais para ${String(m).padStart(2, '0')}/${y}.`;
      const lines = [
        `# Desempenho comercial — ${String(m).padStart(2, '0')}/${y}`,
        '',
        '| Vendedor | Fechado mês | Vendas | Meta | % | Pipeline ativo |',
        '|---|---:|---:|---:|---:|---:|',
      ];
      for (const s of sellers) {
        const pct = s.meta > 0 ? `${Math.round((s.valorFechadoMes / s.meta) * 100)}%` : '—';
        const meta = s.meta > 0 ? brl(s.meta) : '—';
        lines.push(
          `| ${s.ownerName} | ${brl(s.valorFechadoMes)} | ${num(s.fechadosMes)} | ${meta} | ${pct} | ${brl(s.valorPipeline)} (${num(s.leadsAtivos)}) |`,
        );
      }
      return lines.join('\n');
    }),
  );
}
