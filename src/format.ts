// Utilitários de formatação de saída. Respostas de alto sinal, não dumps de dados.

export const CHARACTER_LIMIT = 25000;

/** Corta a resposta no limite de caracteres com aviso claro. */
export function truncate(text: string, limit = CHARACTER_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n[Resposta cortada em ${limit.toLocaleString('pt-BR')} caracteres. Use filtros para reduzir o resultado.]`;
}

/** Formata BRL. */
export function brl(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/** Formata número inteiro pt-BR. */
export function num(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString('pt-BR');
}

/** Data ISO → 'DD/MM/AAAA'. Aceita 'YYYY-MM-DD' ou timestamp ISO. */
export function date(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = iso.slice(0, 10).split('-');
  if (d.length === 3) return `${d[2]}/${d[1]}/${d[0]}`;
  return iso;
}

/** Data+hora ISO → 'DD/MM AAAA HH:MM'. */
export function datetime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/** Ano/mês atuais (fuso America/Sao_Paulo aproximado via offset local do host). */
export function currentYearMonth(): { year: number; month: number } {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

/** Primeiro e último dia (YYYY-MM-DD) de um mês. */
export function monthRange(year: number, month: number): { first: string; last: string } {
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(year, month, 0).getDate();
  return { first: `${year}-${mm}-01`, last: `${year}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

/** Envelopa um payload como resultado de tool (texto único). */
export function textResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text: truncate(text) }],
    ...(isError ? { isError: true } : {}),
  };
}
