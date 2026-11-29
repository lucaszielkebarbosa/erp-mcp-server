// Cliente HTTP do ERP.
//
// O ERP não expõe uma API REST tradicional: o núcleo é o endpoint de consulta (`ROUTES.query`),
// um "mini-PostgREST" que recebe um QuerySpec serializável, autentica pelo cookie de
// sessão e executa no Postgres COM RLS aplicado — ou
// seja, todo acesso já fica escopado à empresa do usuário logado.
//
// Este cliente faz login uma vez, guarda o cookie e o reusa em todas as chamadas
// (tanto a consulta quanto as rotas de agregação). No 401, refaz o login uma vez.

import { ROUTES, TABLES } from './schema.js';

export interface Filter {
  col: string;
  op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'is' | 'like' | 'ilike' | 'contains';
  value: unknown;
  negate?: boolean;
}

export interface OrderBy {
  col: string;
  ascending: boolean;
  nullsFirst?: boolean;
}

export interface QuerySpec {
  table: string;
  action: 'select' | 'insert' | 'update' | 'delete' | 'upsert';
  columns?: string;
  values?: Record<string, unknown> | Record<string, unknown>[];
  onConflict?: string;
  filters?: Filter[];
  orGroups?: string[];
  order?: OrderBy[];
  limit?: number;
  returning?: boolean;
  single?: 'one' | 'maybe' | null;
}

/** Identidade da conta logada, resolvida uma vez e cacheada. */
export interface Identity {
  userId: string;
  companyId: string;
  email: string;
  name: string;
  role: string;
}

export class ErpError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ErpError';
  }
}


export class ErpClient {
  private cookie: string | null = null;
  private identity: Identity | null = null;

  // Credenciais são validadas no login (não no construtor), para o servidor
  // conseguir listar as tools mesmo sem .env — o erro só aparece ao chamar.
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly email: string,
    private readonly password: string,
    private readonly sessionCookie = 'session',
  ) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
  }

  /** Recusa enviar credenciais por HTTP puro (só aceita http:// em localhost). */
  private assertSafeBaseUrl(): void {
    let url: URL;
    try {
      url = new URL(this.baseUrl);
    } catch {
      throw new ErpError(`ERP_BASE_URL inválida: "${this.baseUrl}"`, 'CONFIG');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) {
      throw new ErpError('ERP_BASE_URL precisa ser https:// (http só é aceito em localhost)', 'CONFIG');
    }
  }

  // ── Autenticação ───────────────────────────────────────────────────────────

  private async login(): Promise<void> {
    if (!this.baseUrl) throw new ErpError('ERP_BASE_URL ausente', 'CONFIG');
    this.assertSafeBaseUrl();
    if (!this.email || !this.password) {
      throw new ErpError('ERP_EMAIL / ERP_PASSWORD ausentes no .env', 'CONFIG');
    }
    const res = await fetch(`${this.baseUrl}${ROUTES.login}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: this.email, password: this.password }),
    });

    const json = (await res.json().catch(() => null)) as
      | { data?: { mfaRequired?: boolean }; error?: { message?: string } }
      | null;

    if (!res.ok) {
      throw new ErpError(
        json?.error?.message ?? 'Falha no login',
        res.status === 401 ? 'BAD_CREDENTIALS' : 'LOGIN_FAILED',
        res.status,
      );
    }
    if (json?.data?.mfaRequired) {
      throw new ErpError(
        'A conta exige verificação por e-mail (1º acesso). Faça login uma vez no painel para confirmar o e-mail e tente de novo.',
        'MFA_REQUIRED',
      );
    }

    const setCookie = res.headers.getSetCookie?.() ?? [];
    const session = setCookie
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith(`${this.sessionCookie}=`));

    if (!session) {
      throw new ErpError('Login não retornou cookie de sessão', 'NO_SESSION');
    }
    this.cookie = session;
  }

  /** Garante uma sessão válida antes de chamar. */
  private async ensureSession(): Promise<void> {
    if (!this.cookie) await this.login();
  }

  // ── Request genérico (com retry de sessão no 401) ───────────────────────────

  private async raw(path: string, init: RequestInit, retry = true): Promise<Response> {
    await this.ensureSession();
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        cookie: this.cookie!,
      },
    });

    if (res.status === 401 && retry) {
      this.cookie = null;
      this.identity = null;
      return this.raw(path, init, false);
    }
    return res;
  }

  /** GET numa rota do ERP que devolve JSON. */
  async getJson<T = unknown>(path: string): Promise<T> {
    const res = await this.raw(path, { method: 'GET' });
    const json = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      throw new ErpError(
        (json as { error?: string })?.error ?? `GET ${path} falhou`,
        'HTTP_ERROR',
        res.status,
      );
    }
    return json as T;
  }

  /** POST numa rota do ERP que devolve JSON. */
  async postJson<T = unknown>(path: string, body: unknown): Promise<T> {
    const res = await this.raw(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      throw new ErpError(
        (json as { error?: string })?.error ?? `POST ${path} falhou`,
        'HTTP_ERROR',
        res.status,
      );
    }
    return json as T;
  }

  // ── Motor de dados (ROUTES.query) ──────────────────────────────────────────────

  /** Executa um QuerySpec e devolve as linhas (ou lança em caso de erro). */
  async query<T = Record<string, unknown>>(spec: QuerySpec): Promise<T[]> {
    const res = await this.raw(ROUTES.query, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filters: [],
        order: [],
        returning: spec.action !== 'select',
        single: null,
        ...spec,
      }),
    });

    const json = (await res.json().catch(() => null)) as
      | { data: T | T[] | null; error: { message?: string } | null }
      | null;

    if (!res.ok || json?.error) {
      throw new ErpError(
        json?.error?.message ?? `Consulta a ${spec.table} falhou`,
        'QUERY_ERROR',
        res.status,
      );
    }
    const data = json?.data;
    if (data == null) return [];
    return Array.isArray(data) ? data : [data];
  }

  /** Conveniência: query que espera no máximo uma linha. */
  async queryOne<T = Record<string, unknown>>(spec: QuerySpec): Promise<T | null> {
    const rows = await this.query<T>({ ...spec, limit: 1 });
    return rows[0] ?? null;
  }

  // ── Identidade ──────────────────────────────────────────────────────────────

  /** Resolve (e cacheia) o usuário logado + empresa. Necessário para inserts. */
  async me(): Promise<Identity> {
    if (this.identity) return this.identity;
    await this.ensureSession();

    const meRes = await this.getJson<{ data: { user: { id: string; email: string | null } | null } }>(
      ROUTES.me,
    );
    const user = meRes?.data?.user;
    if (!user?.id) throw new ErpError('Sessão sem usuário', 'NO_USER');

    const profile = await this.queryOne<{ company_id: string; full_name: string | null; role: string | null }>({
      table: TABLES.users,
      action: 'select',
      columns: 'company_id, full_name, role',
      filters: [{ col: 'id', op: 'eq', value: user.id }],
      single: 'one',
    });
    if (!profile?.company_id) throw new ErpError('Perfil sem empresa', 'NO_COMPANY');

    this.identity = {
      userId: user.id,
      companyId: profile.company_id,
      email: user.email ?? this.email,
      name: profile.full_name ?? 'MCP',
      role: profile.role ?? 'authenticated',
    };
    return this.identity;
  }
}
