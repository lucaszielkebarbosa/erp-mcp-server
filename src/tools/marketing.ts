// Tool de visão de marketing: contas, campanhas e KPIs dos últimos 30 dias.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { route } from '../schema.js';
import type { ErpClient } from '../client.js';
import { brl, num } from '../format.js';
import { formatArg, handle, READ_ONLY } from './_shared.js';

interface MktCampaign {
  name: string;
  platform: string;
  status: string;
  account_name: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  reach: number;
  ctr: number;
}

interface MktOverview {
  accounts?: { platform: string; account_name: string; last_synced_at: string | null }[];
  campaigns?: MktCampaign[];
  totals?: { spend?: number; impressions?: number; clicks?: number; conversions?: number };
}

export function registerMarketingTools(server: McpServer, client: ErpClient): void {
  server.registerTool(
    'marketing_overview',
    {
      title: 'Visão de marketing (Ads)',
      description:
        'Contas de anúncio conectadas, campanhas e KPIs agregados dos últimos 30 dias (gasto, impressões, ' +
        'cliques, conversões, CTR, CPL). Puxa do endpoint de marketing do ERP (Meta/Google Ads).',
      inputSchema: { ...formatArg },
      annotations: READ_ONLY,
    },
    handle(async ({ format }) => {
      const data = await client.getJson<MktOverview>(route('marketingOverview'));
      const campaigns = data.campaigns ?? [];

      if (format === 'json') return JSON.stringify(data, null, 2);

      if (!campaigns.length && !(data.accounts ?? []).length) {
        return 'Nenhuma conta de anúncio conectada ou sem dados nos últimos 30 dias.';
      }

      const totSpend = campaigns.reduce((a, c) => a + Number(c.spend ?? 0), 0);
      const totConv = campaigns.reduce((a, c) => a + Number(c.conversions ?? 0), 0);
      const totClicks = campaigns.reduce((a, c) => a + Number(c.clicks ?? 0), 0);

      const lines = [
        '# Marketing — últimos 30 dias',
        '',
        `- Gasto total: **${brl(totSpend)}** · Conversões: **${num(totConv)}** · Cliques: **${num(totClicks)}**`,
        totConv > 0 ? `- CPL médio: **${brl(totSpend / totConv)}**` : '',
      ].filter(Boolean);

      if ((data.accounts ?? []).length) {
        lines.push('', '## Contas conectadas');
        for (const a of data.accounts!) lines.push(`- ${a.account_name} (${a.platform})`);
      }

      if (campaigns.length) {
        lines.push('', '## Campanhas', '| Campanha | Plataforma | Status | Gasto | Conv | CTR |', '|---|---|---|---:|---:|---:|');
        for (const c of [...campaigns].sort((a, b) => Number(b.spend ?? 0) - Number(a.spend ?? 0))) {
          lines.push(
            `| ${c.name} | ${c.platform} | ${c.status} | ${brl(c.spend)} | ${num(c.conversions)} | ${Number(c.ctr ?? 0).toFixed(2)}% |`,
          );
        }
      }
      return lines.join('\n');
    }),
  );
}
