// Helpers compartilhados pelas tools.
import { z } from 'zod';
import { ErpError } from '../client.js';
import { textResult } from '../format.js';

/** Formato de saída suportado por todas as tools de listagem. */
export const formatArg = {
  format: z
    .enum(['markdown', 'json'])
    .default('markdown')
    .describe('Formato da resposta: markdown (humano) ou json (máquina).'),
};

/**
 * Limpa um termo de busca livre antes de interpolar num filtro `ilike` / orGroup.
 * Vírgula, parênteses e ponto mudam a gramática do orGroup (`col.op.valor,col.op.valor`),
 * e `%`/`_` são curingas do LIKE. O RLS já limita o estrago ao tenant do usuário, mas
 * texto vindo do modelo não deve conseguir reescrever o filtro.
 */
export function sanitizeSearch(term: string): string {
  return term.replace(/[,().%_*\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/** Traduz um erro qualquer numa mensagem acionável para o agente. */
export function toErrorText(error: unknown): string {
  if (error instanceof ErpError) {
    switch (error.code) {
      case 'BAD_CREDENTIALS':
        return 'Credenciais inválidas. Confira ERP_EMAIL / ERP_PASSWORD no .env.';
      case 'MFA_REQUIRED':
        return error.message;
      case 'CONFIG':
        return `Configuração ausente: ${error.message}`;
      default:
        return error.message;
    }
  }
  if (error instanceof z.ZodError) {
    return `Entrada inválida: ${error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ')}`;
  }
  return error instanceof Error ? error.message : 'Erro inesperado';
}

/** Envolve o handler de uma tool com tratamento de erro padronizado. */
export function handle<A>(
  fn: (args: A) => Promise<string>,
): (args: A) => Promise<ReturnType<typeof textResult>> {
  return async (args: A) => {
    try {
      return textResult(await fn(args));
    } catch (error) {
      return textResult(`Erro: ${toErrorText(error)}`, true);
    }
  };
}

/** Anotações padrão para tools somente-leitura. */
export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

/** Anotações para tools que escrevem/criam dados (não destrutivas). */
export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
