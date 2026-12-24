"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface CompanyInfo {
  legalName: string | null;
  cnpj: string | null;
}

function formatCnpj(raw: string): string {
  const d = raw.replace(/\D/g, "");
  if (d.length !== 14) return raw;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

/** Razão social e CNPJ definidos pelo admin; não renderiza nada se estiverem vazios. */
export function CompanyLine() {
  const [company, setCompany] = useState<CompanyInfo | null>(null);

  useEffect(() => {
    apiFetch<{ company?: CompanyInfo }>("/api/public-config")
      .then((cfg) => setCompany(cfg.company ?? null))
      .catch(() => {});
  }, []);

  if (!company || (!company.legalName && !company.cnpj)) return null;
  return (
    <p>
      {company.legalName}
      {company.legalName && company.cnpj ? " · " : ""}
      {company.cnpj ? `CNPJ ${formatCnpj(company.cnpj)}` : ""}
    </p>
  );
}
