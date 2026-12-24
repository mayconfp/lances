import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code?: string) =>
  new AppError(400, msg, code);
export const unauthorized = (msg = "Faça login para continuar") =>
  new AppError(401, msg, "UNAUTHORIZED");
export const paymentRequired = (msg: string, code = "INSUFFICIENT_TOKENS") =>
  new AppError(402, msg, code);
export const forbidden = (msg = "Acesso negado", code?: string) =>
  new AppError(403, msg, code);
export const notFound = (msg = "Registro não encontrado") =>
  new AppError(404, msg, "NOT_FOUND");
export const conflict = (msg: string, code?: string) =>
  new AppError(409, msg, code);
export const tooManyRequests = (msg = "Muitas requisições. Aguarde um momento.") =>
  new AppError(429, msg, "RATE_LIMIT_EXCEEDED");

export function isPgUniqueViolation(err: unknown): {
  isUnique: boolean;
  constraint?: string;
} {
  if (typeof err === "object" && err !== null && "code" in err) {
    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr.code === "23505") {
      return { isUnique: true, constraint: pgErr.constraint };
    }
  }
  return { isUnique: false };
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  const requestId = req.requestId || "unknown";

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      requestId,
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || "Dados de entrada inválidos",
      fields: err.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
      })),
      requestId,
    });
    return;
  }

  // Erros do Postgres por entrada inválida (ex.: ID que não é UUID, número fora do limite):
  // viram 400 sem revelar nada do banco.
  const pgCode =
    typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code) : "";
  if (pgCode === "22P02" || pgCode === "22003" || pgCode === "22007" || pgCode === "22008") {
    res.status(400).json({ error: "Dados inválidos", requestId });
    return;
  }

  const bodyErr = err as { type?: string; status?: number };
  if (bodyErr?.type === "entity.too.large" || bodyErr?.status === 413) {
    res.status(413).json({
      error: "Corpo da requisição excede o limite permitido (64 KiB)",
      requestId,
    });
    return;
  }
  if (err instanceof SyntaxError && bodyErr?.status === 400) {
    res.status(400).json({
      error: "JSON malformado",
      requestId,
    });
    return;
  }

  console.error(`[api] unhandled error requestId=${requestId}`, {
    name: err instanceof Error ? err.name : typeof err,
    code:
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : undefined,
  });

  res.status(500).json({
    error: "Erro interno do servidor",
    requestId,
  });
}
