// Tool de resumo financeiro do mês: entradas, saídas, saldo e inadimplência.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TABLES } from '../schema.js';
import type { ErpClient } from '../client.js';
import { brl, num, currentYearMonth, monthRange } from '../format.js';
import { formatArg, handle, READ_ONLY } from './_shared.js';

export function registerFinancialTools(server: McpServer, client: ErpClient): void {
  server.registerTool(
    'financial_summary',
    {
      title: 'Resumo financeiro do mês',
      description:
        'Entradas, saídas e saldo do mês, com quebra por categoria, ' +
        'mais a lista de clientes inadimplentes. Padrão: mês atual.',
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
      const { first, last } = monthRange(y, m);

      // Entradas do mês.
      const entries = await client.query<{
        gross_value: number | null; net_value: number | null; category: string | null; description: string | null;
      }>({
        table: TABLES.income,
        action: 'select',
        columns: 'gross_value, net_value, category, description',
        filters: [
          { col: 'ref_year', op: 'eq', value: y },
          { col: 'ref_month', op: 'eq', value: m },
        ],
        limit: 5000,
      });

      // Saídas do mês (por data).
      const expenses = await client.query<{ value: number | null; category: string | null; description: string | null }>({
        table: TABLES.expenses,
        action: 'select',
        columns: 'value, category, description',
        filters: [
          { col: 'date', op: 'gte', value: first },
          { col: 'date', op: 'lte', value: last },
        ],
        limit: 5000,
      });

      // Inadimplentes (independente de mês).
      const overdue = await client.query<{ nome: string; empresa: string | null; valor: number | null; cobranca_note: string | null }>({
        table: TABLES.leads,
        action: 'select',
        columns: 'nome, empresa, valor, cobranca_note',
        filters: [{ col: 'inadimplente', op: 'is', value: true }],
        order: [{ col: 'valor', ascending: false }],
        limit: 200,
      });

      const grossIn = entries.reduce((a, e) => a + Number(e.gross_value ?? 0), 0);
      const netIn = entries.reduce((a, e) => a + Number(e.net_value ?? e.gross_value ?? 0), 0);
      const totalOut = expenses.reduce((a, e) => a + Number(e.value ?? 0), 0);
      const saldo = netIn - totalOut;
      const overdueTotal = overdue.reduce((a, l) => a + Number(l.valor ?? 0), 0);

      const byCat = (rows: { category: string | null }[], val: (r: any) => number) => {
        const map = new Map<string, number>();
        for (const r of rows) map.set(r.category ?? 'sem categoria', (map.get(r.category ?? 'sem categoria') ?? 0) + val(r));
        return [...map.entries()].sort((a, b) => b[1] - a[1]);
      };

      if (format === 'json') {
        return JSON.stringify(
          {
            period: { year: y, month: m },
            entradas: { bruto: grossIn, liquido: netIn, count: entries.length },
            saidas: { total: totalOut, count: expenses.length },
            saldo,
            inadimplencia: { total: overdueTotal, count: overdue.length, leads: overdue },
          },
          null,
          2,
        );
      }

      const lines = [
        `# Financeiro — ${String(m).padStart(2, '0')}/${y}`,
        '',
        `- **Entradas:** ${brl(netIn)} líquido (${brl(grossIn)} bruto) · ${num(entries.length)} lançamentos`,
        `- **Saídas:** ${brl(totalOut)} · ${num(expenses.length)} lançamentos`,
        `- **Saldo:** ${saldo >= 0 ? '🟢' : '🔴'} **${brl(saldo)}**`,
      ];

      const inCat = byCat(entries, (r) => Number(r.net_value ?? r.gross_value ?? 0));
      if (inCat.length) {
        lines.push('', '## Entradas por categoria');
        for (const [c, v] of inCat) lines.push(`- ${c}: ${brl(v)}`);
      }
      const outCat = byCat(expenses, (r) => Number(r.value ?? 0));
      if (outCat.length) {
        lines.push('', '## Saídas por categoria');
        for (const [c, v] of outCat) lines.push(`- ${c}: ${brl(v)}`);
      }
      if (overdue.length) {
        lines.push('', `## Inadimplência — ${brl(overdueTotal)} (${num(overdue.length)})`);
        for (const l of overdue.slice(0, 20)) {
          lines.push(`- ${l.nome}${l.empresa ? ` · ${l.empresa}` : ''}: ${brl(l.valor)}${l.cobranca_note ? ` — ${l.cobranca_note}` : ''}`);
        }
      }
      return lines.join('\n');
    }),
  );
}
