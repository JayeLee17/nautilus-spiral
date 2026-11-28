export const normPath = (p) => String(p || "").replace(/\\/g, "/");
export const pathBase = (p) => normPath(p).replace(/\/+$/, "").split("/").pop() || "";
export const isAbsPath = (p) => /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(String(p || ""));
export const splitList = (s) => (s || "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
