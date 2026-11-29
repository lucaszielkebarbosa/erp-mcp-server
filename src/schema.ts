// Mapa de rotas e tabelas do ERP.
//
// Os valores abaixo são nomes genéricos. Para apontar o servidor para um ERP real,
// aponte ERP_SCHEMA_FILE para um JSON com as chaves que quiser sobrescrever, ex.:
//   { "routes": { "query": "/api/v2/data" }, "tables": { "leads": "crm_leads" } }
// Assim o código das tools não muda quando a API ou o banco mudam de nome.

import { readFileSync } from 'node:fs';

export const ROUTES = {
  /** POST {email, password} → Set-Cookie de sessão. */
  login: '/auth/login',
  /** GET → { data: { user: { id, email } } } */
  me: '/auth/me',
  /** POST QuerySpec → { data, error }, executado com RLS do usuário. */
  query: '/query',
  /** GET → { [pipeline]: string[] } ordem das fases por pipeline. */
  crmStages: '/crm/stages',
  /** GET/POST atividades de um lead; `:id` é substituído. */
  leadActivities: '/crm/leads/:id/activities',
  /** GET ?year=&month= → metas por vendedor. */
  salesTargets: '/sales/targets',
  /** GET → contas de anúncio e campanhas dos últimos 30 dias. */
  marketingOverview: '/marketing/overview',
  /** POST {conversation_id, text} */
  whatsappSend: '/whatsapp/send',
};

export const TABLES = {
  leads: 'crm_leads',
  leadInstallments: 'crm_lead_installments',
  users: 'users',
  income: 'finance_income',
  expenses: 'finance_expenses',
  conversations: 'wa_conversations',
};

/** Aplica o JSON de ERP_SCHEMA_FILE (se houver) por cima dos padrões. */
export function loadSchemaOverrides(path: string | undefined): void {
  if (!path) return;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as {
    routes?: Partial<typeof ROUTES>;
    tables?: Partial<typeof TABLES>;
  };
  Object.assign(ROUTES, raw.routes ?? {});
  Object.assign(TABLES, raw.tables ?? {});
}

export function route(name: keyof typeof ROUTES, id?: string): string {
  const r = ROUTES[name];
  return id === undefined ? r : r.replace(':id', encodeURIComponent(id));
}
