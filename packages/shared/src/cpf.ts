export function cleanDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function isValidCpf(raw: string): boolean {
  const cpf = cleanDigits(raw);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  const digits = cpf.split("").map(Number);

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += digits[i] * (10 - i);
  }
  let check = (sum * 10) % 11;
  if (check === 10) check = 0;
  if (check !== digits[9]) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += digits[i] * (11 - i);
  }
  check = (sum * 10) % 11;
  if (check === 10) check = 0;
  return check === digits[10];
}

export function isValidCnpj(raw: string): boolean {
  if (/[a-zA-Z]/.test(raw)) return false;
  const cnpj = cleanDigits(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const digits = cnpj.split("").map(Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += digits[i] * w1[i];
  let rem = sum % 11;
  const d1 = rem < 2 ? 0 : 11 - rem;
  if (digits[12] !== d1) return false;

  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  sum = 0;
  for (let i = 0; i < 13; i++) sum += digits[i] * w2[i];
  rem = sum % 11;
  const d2 = rem < 2 ? 0 : 11 - rem;
  return digits[13] === d2;
}

export type VenoPixKeyType = "CPF" | "CNPJ" | "EMAIL" | "EVP" | "QRCODE";

export type ClassifiedPixKey =
  | { ok: true; pixType: VenoPixKeyType; pixKey: string; document: string }
  | { ok: false; error: string };

export function classifyCashoutPixKey(
  rawKey: string,
  holderCpf: string
): ClassifiedPixKey {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { ok: false, error: "Informe uma chave PIX válida para saque." };
  }
  const isEmv = trimmed.startsWith("000201");
  if (isEmv) {
    if (trimmed.length > 500) {
      return { ok: false, error: "Payload Pix Copia e Cola excede 500 caracteres." };
    }
    return {
      ok: true,
      pixType: "QRCODE",
      pixKey: trimmed,
      document: cleanDigits(holderCpf),
    };
  }
  if (trimmed.length > 140) {
    return { ok: false, error: "Chave PIX excede o limite de 140 caracteres." };
  }

  if (trimmed.includes("@")) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return { ok: false, error: "Chave PIX de e-mail inválida." };
    }
    return {
      ok: true,
      pixType: "EMAIL",
      pixKey: trimmed.toLowerCase(),
      document: cleanDigits(holderCpf),
    };
  }

  if (
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
      trimmed
    ) ||
    /^[0-9a-fA-F]{32}$/.test(trimmed)
  ) {
    return {
      ok: true,
      pixType: "EVP",
      pixKey: trimmed,
      document: cleanDigits(holderCpf),
    };
  }

  if (
    trimmed.startsWith("+") ||
    /^\(\d{2}\)\s*9?\d{4,5}-\d{4}$/.test(trimmed)
  ) {
    return {
      ok: false,
      error:
        "Saque via chave de telefone não é permitido. Use CPF, CNPJ, e-mail ou chave aleatória (EVP).",
    };
  }

  if (/[a-zA-Z]/.test(trimmed)) {
    return {
      ok: false,
      error:
        "CNPJ alfanumérico ou formato de chave inválido não é aceito para saque. Use CPF, CNPJ numérico, e-mail ou chave aleatória.",
    };
  }

  const digits = cleanDigits(trimmed);
  if (digits.length === 11) {
    if (!isValidCpf(digits)) {
      return {
        ok: false,
        error:
          "Chave CPF inválida (nota: chaves de telefone não são aceitas para saque; use CPF, e-mail ou chave aleatória).",
      };
    }
    const cleanHolder = cleanDigits(holderCpf);
    if (cleanHolder && digits !== cleanHolder) {
      return {
        ok: false,
        error:
          "Para chave PIX do tipo CPF, a chave deve ser o mesmo CPF titular da sua conta.",
      };
    }
    return {
      ok: true,
      pixType: "CPF",
      pixKey: digits,
      document: digits,
    };
  }

  if (digits.length === 14) {
    if (!isValidCnpj(trimmed)) {
      return {
        ok: false,
        error: "Chave CNPJ com dígito verificador inválido.",
      };
    }
    return {
      ok: true,
      pixType: "CNPJ",
      pixKey: digits,
      document: digits,
    };
  }

  return {
    ok: false,
    error:
      "Formato de chave PIX não reconhecido. Use CPF, CNPJ, e-mail ou chave aleatória (EVP).",
  };
}

export function formatCpf(raw: string): string {
  const d = cleanDigits(raw).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

export function formatPhone(raw: string): string {
  const d = cleanDigits(raw).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function formatCep(raw: string): string {
  const d = cleanDigits(raw).slice(0, 8);
  if (d.length <= 5) return d;
  return `${d.slice(0, 5)}-${d.slice(5)}`;
}

const DDD_TO_UF: Record<string, string> = {
  "11": "SP", "12": "SP", "13": "SP", "14": "SP", "15": "SP", "16": "SP", "17": "SP", "18": "SP", "19": "SP",
  "21": "RJ", "22": "RJ", "24": "RJ",
  "27": "ES", "28": "ES",
  "31": "MG", "32": "MG", "33": "MG", "34": "MG", "35": "MG", "37": "MG", "38": "MG",
  "41": "PR", "42": "PR", "43": "PR", "44": "PR", "45": "PR", "46": "PR",
  "47": "SC", "48": "SC", "49": "SC",
  "51": "RS", "53": "RS", "54": "RS", "55": "RS",
  "61": "DF",
  "62": "GO", "64": "GO",
  "63": "TO",
  "65": "MT", "66": "MT",
  "67": "MS",
  "68": "AC",
  "69": "RO",
  "71": "BA", "73": "BA", "74": "BA", "75": "BA", "77": "BA",
  "79": "SE",
  "81": "PE", "87": "PE",
  "82": "AL",
  "83": "PB",
  "84": "RN",
  "85": "CE", "88": "CE",
  "86": "PI", "89": "PI",
  "91": "PA", "93": "PA", "94": "PA",
  "92": "AM", "97": "AM",
  "95": "RR",
  "96": "AP",
  "98": "MA", "99": "MA",
};

export function ufFromPhone(raw: string): string {
  const d = cleanDigits(raw);
  if (d.length >= 2) {
    const ddd = d.slice(0, 2);
    if (DDD_TO_UF[ddd]) return DDD_TO_UF[ddd];
  }
  return "SP";
}
