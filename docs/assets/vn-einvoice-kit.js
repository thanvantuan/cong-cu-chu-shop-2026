export function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ba.length ^ bb.length;
  const maxLen = Math.max(ba.length, bb.length);
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}


const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const LATIN1_DECODER = new TextDecoder("latin1");

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;
const DEFAULT_MAX_ZIP_DEPTH = 2;
const DEFAULT_MAX_ZIP_ENTRIES = 600;
const DEFAULT_MAX_SINGLE_XML_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_XML_BYTES = 40 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_ZIP_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_COMPRESSION_RATIO = 120;

export const OCSP_OFFLINE_DISCLAIMER =
  "Kiểm tra toàn vẹn cấu trúc XML offline — không thay thế tra cứu hiệu lực chứng thư số OCSP/CRL trên cổng Tổng cục Thuế.";

export const HD58_PRODUCT_TAGS = Object.freeze(["XML", "SEO", "SKU", "BOT"]);
const HD58_PRODUCT_TAG_SET = new Set(HD58_PRODUCT_TAGS);
const CROCKFORD_SAFE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function createTaggedError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw createTaggedError("INVALID_ZIP_BUFFER", "Dữ liệu đầu vào phải là ArrayBuffer hoặc Uint8Array.");
}

function decodeZipFileName(bytes, flags) {
  const isUtf8 = (flags & 0x0800) !== 0;
  if (isUtf8) return UTF8_DECODER.decode(bytes);
  const utf8Text = UTF8_DECODER.decode(bytes);
  if (!utf8Text.includes("\uFFFD")) return utf8Text;
  return LATIN1_DECODER.decode(bytes);
}

function assertSafeArchivePath(entryName) {
  const normalized = String(entryName || "").replace(/\\/g, "/");
  if (normalized.includes("\0")) {
    throw createTaggedError("PATH_TRAVERSAL_FORBIDDEN", `Tên tệp trong ZIP chứa ký tự NUL không hợp lệ.`);
  }
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw createTaggedError("PATH_TRAVERSAL_FORBIDDEN", `Đường dẫn tuyệt đối trong ZIP bị từ chối: ${normalized}`);
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw createTaggedError("PATH_TRAVERSAL_FORBIDDEN", `Phát hiện đường dẫn thoát thư mục (..): ${normalized}`);
  }
  return normalized;
}

function findEocdOffset(bytes) {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

async function decompressZipPayloadStream(
  payloadSlice,
  method,
  { compressedSize, maxBytes, maxRatio, entryName }
) {
  if (method === 0) {
    if (payloadSlice.byteLength > maxBytes) {
      throw createTaggedError(
        "ZIP_BOMB_LIMIT_EXCEEDED",
        `Tệp "${entryName}" vượt ngưỡng dung lượng tối đa ${maxBytes} byte.`
      );
    }
    return payloadSlice;
  }

  if (method !== 8) {
    throw createTaggedError(
      "UNSUPPORTED_ZIP_METHOD",
      `Phương thức nén ZIP (${method}) trên tệp "${entryName}" chưa được hỗ trợ.`
    );
  }

  if (typeof globalThis.DecompressionStream !== "function") {
    throw createTaggedError(
      "DECOMPRESSION_UNAVAILABLE",
      "Môi trường chạy thiếu Web Standard DecompressionStream('deflate-raw')."
    );
  }

  const stream = new Blob([payloadSlice]).stream().pipeThrough(new globalThis.DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks = [];
  let totalRead = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalRead += value.byteLength;
      if (totalRead > maxBytes) {
        await reader.cancel().catch(() => {});
        throw createTaggedError(
          "ZIP_BOMB_LIMIT_EXCEEDED",
          `Luồng giải nén "${entryName}" vượt trần ${maxBytes} byte.`
        );
      }

      if (totalRead > 16384 && (compressedSize <= 0 || totalRead > compressedSize * maxRatio)) {
        await reader.cancel().catch(() => {});
        throw createTaggedError(
          "ZIP_BOMB_LIMIT_EXCEEDED",
          `Tỷ lệ nén bất thường trên "${entryName}" vượt ngưỡng ${maxRatio}:1.`
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (err?.code === "ZIP_BOMB_LIMIT_EXCEEDED") throw err;
    throw createTaggedError("CORRUPT_ZIP_ENTRY", `Lỗi giải nén tệp "${entryName}": ${err?.message || "không rõ"}`);
  }

  const combined = new Uint8Array(totalRead);
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return combined;
}

async function extractZipRecursive(bytes, opts, state, depth, prefixPath) {
  if (bytes.byteLength < 22) {
    throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Tệp ZIP quá nhỏ hoặc bị cắt cụt.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0 || view.getUint32(eocdOffset, true) !== ZIP_EOCD_SIG) {
    throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Không tìm thấy End of Central Directory (PKZIP).");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw createTaggedError("UNSUPPORTED_ZIP64", "Không hỗ trợ tệp ZIP64 vượt chuẩn hóa đơn.");
  }
  if (diskNum !== 0 || cdDisk !== 0) {
    throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Không hỗ trợ tệp ZIP chia nhiều phân mảnh.");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Bảng Central Directory vượt phạm vi tệp ZIP.");
  }

  let cdCursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < entryCount && cdCursor < cdEnd; i += 1) {
    if (cdCursor + 46 > cdEnd || view.getUint32(cdCursor, true) !== ZIP_CD_SIG) {
      throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Cấu trúc Central Directory của tệp ZIP không hợp lệ.");
    }

    const flags = view.getUint16(cdCursor + 8, true);
    const method = view.getUint16(cdCursor + 10, true);
    const compressedSize = view.getUint32(cdCursor + 20, true);
    const uncompressedSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localHeaderOffset = view.getUint32(cdCursor + 42, true);

    const headerRecordEnd = cdCursor + 46 + nameLen + extraLen + commentLen;
    if (headerRecordEnd > cdEnd) {
      throw createTaggedError("CORRUPT_ZIP_ARCHIVE", "Mục trong Central Directory vượt biên.");
    }

    const nameBytes = bytes.subarray(cdCursor + 46, cdCursor + 46 + nameLen);
    const rawName = decodeZipFileName(nameBytes, flags);
    cdCursor = headerRecordEnd;

    const cleanName = assertSafeArchivePath(rawName);
    if (!cleanName || cleanName.endsWith("/")) continue;

    state.entriesVisited += 1;
    if (state.entriesVisited > opts.maxEntries) {
      throw createTaggedError(
        "ZIP_BOMB_LIMIT_EXCEEDED",
        `Số lượng mục trong lô ZIP vượt trần cho phép (${opts.maxEntries}).`
      );
    }

    const lower = cleanName.toLowerCase();
    const isXml = lower.endsWith(".xml");
    const isNestedZip = lower.endsWith(".zip");
    if (!isXml && !isNestedZip) {
      state.skippedEntries.push(prefixPath ? `${prefixPath}/${cleanName}` : cleanName);
      continue;
    }

    if ((flags & 0x0001) !== 0) {
      throw createTaggedError("ENCRYPTED_ZIP_ENTRY", `Tệp "${cleanName}" được đặt mật khẩu (chưa hỗ trợ).`);
    }

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw createTaggedError("UNSUPPORTED_ZIP64", `Tệp "${cleanName}" dùng chuẩn ZIP64.`);
    }

    if (localHeaderOffset + 30 > cdOffset || view.getUint32(localHeaderOffset, true) !== ZIP_LFH_SIG) {
      throw createTaggedError("CORRUPT_ZIP_ARCHIVE", `Local File Header của "${cleanName}" không hợp lệ.`);
    }

    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    if ((localFlags & 0x0001) !== 0) {
      throw createTaggedError("ENCRYPTED_ZIP_ENTRY", `Tệp "${cleanName}" được đặt mật khẩu (chưa hỗ trợ).`);
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw createTaggedError("CORRUPT_ZIP_ARCHIVE", `Vùng dữ liệu nén của "${cleanName}" bị cắt cụt.`);
    }

    const entryLimit = isNestedZip ? opts.maxSingleZipBytes : opts.maxSingleXmlBytes;
    if (uncompressedSize > entryLimit) {
      throw createTaggedError(
        "ZIP_BOMB_LIMIT_EXCEEDED",
        `Khai báo dung lượng "${cleanName}" (${uncompressedSize} B) vượt trần ${entryLimit} B.`
      );
    }

    const payloadSlice = bytes.subarray(dataStart, dataEnd);
    const fullDisplayPath = prefixPath ? `${prefixPath}/${cleanName}` : cleanName;
    const rawUnpacked = await decompressZipPayloadStream(payloadSlice, method, {
      compressedSize,
      maxBytes: entryLimit,
      maxRatio: opts.maxCompressionRatio,
      entryName: fullDisplayPath,
    });

    if (isNestedZip) {
      if (depth >= opts.maxNestingDepth) {
        state.skippedEntries.push(fullDisplayPath);
        continue;
      }
      await extractZipRecursive(rawUnpacked, opts, state, depth + 1, fullDisplayPath);
      continue;
    }

    if (state.totalXmlBytes + rawUnpacked.byteLength > opts.maxTotalXmlBytes) {
      throw createTaggedError(
        "ZIP_BOMB_LIMIT_EXCEEDED",
        `Tổng dung lượng XML giải nén vượt trần ${opts.maxTotalXmlBytes} byte.`
      );
    }

    state.totalXmlBytes += rawUnpacked.byteLength;
    const baseName = cleanName.split("/").pop() || cleanName;
    state.files.push({
      fileName: baseName,
      sourcePath: fullDisplayPath,
      byteLength: rawUnpacked.byteLength,
      xmlText: UTF8_DECODER.decode(rawUnpacked),
    });
  }
}

export async function extractXmlEntriesFromZipBuffer(
  zipBytes,
  {
    maxNestingDepth = DEFAULT_MAX_ZIP_DEPTH,
    maxEntries = DEFAULT_MAX_ZIP_ENTRIES,
    maxSingleXmlBytes = DEFAULT_MAX_SINGLE_XML_BYTES,
    maxTotalXmlBytes = DEFAULT_MAX_TOTAL_XML_BYTES,
    maxSingleZipBytes = DEFAULT_MAX_SINGLE_ZIP_BYTES,
    maxCompressionRatio = DEFAULT_MAX_COMPRESSION_RATIO,
  } = {}
) {
  const bytes = toUint8Array(zipBytes);
  const opts = {
    maxNestingDepth: Math.max(0, Math.trunc(maxNestingDepth)),
    maxEntries: Math.max(1, Math.trunc(maxEntries)),
    maxSingleXmlBytes: Math.max(1024, Math.trunc(maxSingleXmlBytes)),
    maxTotalXmlBytes: Math.max(1024, Math.trunc(maxTotalXmlBytes)),
    maxSingleZipBytes: Math.max(1024, Math.trunc(maxSingleZipBytes)),
    maxCompressionRatio: Math.max(5, Number(maxCompressionRatio) || DEFAULT_MAX_COMPRESSION_RATIO),
  };
  const state = {
    entriesVisited: 0,
    totalXmlBytes: 0,
    files: [],
    skippedEntries: [],
  };
  await extractZipRecursive(bytes, opts, state, 0, "");
  return {
    files: state.files,
    skippedCount: state.skippedEntries.length,
    skippedEntries: state.skippedEntries,
    totalXmlBytes: state.totalXmlBytes,
  };
}

export function parseVnNumber(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let str = String(raw ?? "").trim();
  if (!str) return 0;

  let negative = false;
  if (str.startsWith("(") && str.endsWith(")")) {
    negative = true;
    str = str.slice(1, -1).trim();
  }
  str = str.replace(/\s+/g, "");
  if (str.startsWith("-")) {
    negative = true;
    str = str.slice(1);
  } else if (str.startsWith("+")) {
    str = str.slice(1);
  }
  if (!str) return 0;

  const hasComma = str.includes(",");
  const hasDot = str.includes(".");

  if (hasComma && hasDot) {
    const lastComma = str.lastIndexOf(",");
    const lastDot = str.lastIndexOf(".");
    str = lastComma > lastDot ? str.replace(/\./g, "").replace(",", ".") : str.replace(/,/g, "");
  } else if (hasComma) {
    const commaGroups = str.match(/,/g) || [];
    if (commaGroups.length > 1 && /^\d{1,3}(?:,\d{3})+$/.test(str)) {
      str = str.replace(/,/g, "");
    } else if (commaGroups.length === 1) {
      str = str.replace(",", ".");
    } else {
      str = str.replace(/,/g, "");
    }
  } else if (hasDot) {
    const dotGroups = str.match(/\./g) || [];
    if (dotGroups.length >= 2 && /^\d{1,3}(?:\.\d{3})+$/.test(str)) {
      str = str.replace(/\./g, "");
    }
  }

  const parsed = Number(str);
  if (!Number.isFinite(parsed)) return 0;
  return negative ? -parsed : parsed;
}

function decodeXmlEntities(text) {
  if (!text || !text.includes("&")) return text;
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (full, code) => {
    if (code === "amp") return "&";
    if (code === "lt") return "<";
    if (code === "gt") return ">";
    if (code === "quot") return '"';
    if (code === "apos") return "'";
    const cp = code.startsWith("#x") ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff) return full;
    try {
      return String.fromCodePoint(cp);
    } catch {
      return full;
    }
  });
}

function stripNamespacePrefix(tagName) {
  const idx = tagName.indexOf(":");
  return idx === -1 ? tagName : tagName.slice(idx + 1);
}

function findTagEndOutsideQuotes(xml, startIndex) {
  let quote = null;
  for (let i = startIndex; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function parseXmlTree(xml) {
  const root = { localName: "#document", children: [], textParts: [] };
  const stack = [root];
  let cursor = 0;

  while (cursor < xml.length) {
    const lt = xml.indexOf("<", cursor);
    if (lt === -1) {
      const tail = xml.slice(cursor);
      if (tail) stack[stack.length - 1].textParts.push(decodeXmlEntities(tail));
      break;
    }

    if (lt > cursor) {
      stack[stack.length - 1].textParts.push(decodeXmlEntities(xml.slice(cursor, lt)));
    }

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) return null;
      cursor = end + 3;
      continue;
    }

    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) return null;
      stack[stack.length - 1].textParts.push(xml.slice(lt + 9, end));
      cursor = end + 3;
      continue;
    }

    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end === -1) return null;
      cursor = end + 2;
      continue;
    }

    const gt = findTagEndOutsideQuotes(xml, lt + 1);
    if (gt === -1) return null;

    const rawTag = xml.slice(lt + 1, gt).trim();
    cursor = gt + 1;
    if (!rawTag) return null;

    if (rawTag.startsWith("/")) {
      const closeLocal = stripNamespacePrefix(rawTag.slice(1).trim());
      if (stack.length <= 1) return null;
      let matchIdx = stack.length - 1;
      while (matchIdx > 0 && stack[matchIdx].localName !== closeLocal) {
        matchIdx -= 1;
      }
      if (matchIdx === 0) return null;
      stack.length = matchIdx;
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const headerBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceMatch = headerBody.match(/^([^\s/]+)/);
    if (!spaceMatch) return null;

    const fullTagName = spaceMatch[1];
    const node = {
      name: fullTagName,
      localName: stripNamespacePrefix(fullTagName),
      children: [],
      textParts: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return stack.length === 1 && root.children.length > 0 ? root : null;
}

function getNodeText(node) {
  if (!node) return "";
  let out = node.textParts.join("");
  for (const child of node.children) {
    out += getNodeText(child);
  }
  return out;
}

function findFirstByLocalName(node, localName) {
  if (!node) return null;
  for (const child of node.children) {
    if (child.localName === localName) return child;
    const deeper = findFirstByLocalName(child, localName);
    if (deeper) return deeper;
  }
  return null;
}

function findAllByLocalName(node, localName, out = []) {
  if (!node) return out;
  for (const child of node.children) {
    if (child.localName === localName) out.push(child);
    findAllByLocalName(child, localName, out);
  }
  return out;
}

function firstText(scopeNode, candidateLocalNames) {
  if (!scopeNode) return "";
  for (const name of candidateLocalNames) {
    const match = findFirstByLocalName(scopeNode, name);
    if (match) {
      const txt = getNodeText(match).trim();
      if (txt) return txt;
    }
  }
  return "";
}

export function normalizeVnTaxRate(raw) {
  const upper = String(raw || "").trim().toUpperCase();
  if (!upper) return "KHAC";
  if (upper === "KCT" || upper === "KKKNT" || upper.startsWith("KHAC")) return upper;
  const num = Number(upper.replace("%", "").trim());
  return Number.isFinite(num) ? `${num}%` : upper;
}

function detectPosCashRegister(serial, invoiceTypeName) {
  const cleanSerial = String(serial || "").trim().toUpperCase();
  const cleanType = String(invoiceTypeName || "").toLowerCase();
  if (cleanType.includes("máy tính tiền")) return true;
  if (/^(?:[1-6])?[CK]\d{2}M[A-Z0-9]{2}$/.test(cleanSerial)) return true;
  return false;
}

function parseTaxRateTable(ttoanNode, items) {
  const summaryRows = findAllByLocalName(ttoanNode, "LTSuat");
  const breakdown = {};

  if (summaryRows.length > 0) {
    for (const row of summaryRows) {
      const rate = normalizeVnTaxRate(firstText(row, ["TSuat"]));
      const preTax = parseVnNumber(firstText(row, ["ThTien"]));
      const taxAmount = parseVnNumber(firstText(row, ["TThue"]));
      if (!breakdown[rate]) breakdown[rate] = { preTaxVnd: 0, taxVnd: 0 };
      breakdown[rate].preTaxVnd += preTax;
      breakdown[rate].taxVnd += taxAmount;
    }
    return breakdown;
  }

  for (const item of items) {
    if (item.isNoteLine) continue;
    const rate = item.taxRate || "KHAC";
    if (!breakdown[rate]) breakdown[rate] = { preTaxVnd: 0, taxVnd: 0 };
    breakdown[rate].preTaxVnd += item.netPreTaxVnd;
    breakdown[rate].taxVnd += item.taxVnd;
  }
  return breakdown;
}

export function parseVnEInvoiceXml(xmlText, { fileName = "" } = {}) {
  if (typeof xmlText !== "string") {
    return { ok: false, fileName, error: "INVALID_XML_INPUT" };
  }
  const clean = xmlText.replace(/^\uFEFF/, "").trim();
  if (!clean || !clean.includes("<")) {
    return { ok: false, fileName, error: "EMPTY_OR_NON_XML" };
  }
  if (UTF8_ENCODER.encode(clean).byteLength > DEFAULT_MAX_SINGLE_XML_BYTES) {
    return { ok: false, fileName, error: "XML_TOO_LARGE" };
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(clean)) {
    return { ok: false, fileName, error: "XXE_OR_DOCTYPE_FORBIDDEN" };
  }

  const doc = parseXmlTree(clean);
  if (!doc) {
    return { ok: false, fileName, error: "MALFORMED_XML" };
  }

  const dlhdon = findFirstByLocalName(doc, "DLHDon") || findFirstByLocalName(doc, "Content") || doc.children[0];
  const hdon = findFirstByLocalName(doc, "HDon") || dlhdon;
  const ttchung = findFirstByLocalName(dlhdon, "TTChung");
  const nban = findFirstByLocalName(dlhdon, "NBan");
  const nmua = findFirstByLocalName(dlhdon, "NMua");
  const ttoan = findFirstByLocalName(dlhdon, "TToan");
  const tthdlquan = findFirstByLocalName(dlhdon, "TTHDLQuan");
  const dscks = findFirstByLocalName(hdon, "DSCKS") || findFirstByLocalName(doc, "DSCKS");

  const templateCode = firstText(ttchung || dlhdon, ["KHMSHDon", "InvoiceSeries"]);
  const serial = firstText(ttchung || dlhdon, ["KHHDon", "SerialNo"]);
  const invoiceNo = firstText(ttchung || dlhdon, ["SHDon", "InvoiceNo"]);
  const issueDate = firstText(ttchung || dlhdon, ["NLap", "TDLap", "ArisingDate"]).slice(0, 10);
  const invoiceTypeName = firstText(ttchung, ["THDon"]);
  const currency = firstText(ttchung, ["DVTTe"]) || "VND";

  const sellerName = firstText(nban, ["Ten", "ComName"]);
  const sellerMst = firstText(nban, ["MST", "ComTaxCode"]);
  const buyerName = firstText(nmua, ["Ten", "HVTNMHang", "CusName"]);
  const buyerMst = firstText(nmua, ["MST", "CusTaxCode"]);
  const buyerCccd = firstText(nmua, ["CCCDan"]);
  const buyerBudgetCode = firstText(nmua, ["MDVQHNSach"]);

  if (!invoiceNo && !sellerMst && !sellerName) {
    return { ok: false, fileName, error: "NOT_VN_EINVOICE_XML" };
  }

  const lineEls = findAllByLocalName(dlhdon, "HHDVu");
  const items = [];
  let lineComputedPreTax = 0;

  for (let i = 0; i < lineEls.length; i += 1) {
    const el = lineEls[i];
    const tchatCode = Math.trunc(parseVnNumber(firstText(el, ["TChat"]))) || 1;
    const isPromoLine = tchatCode === 2;
    const isDiscountLine = tchatCode === 3;
    const isNoteLine = tchatCode === 4;

    const rawPreTax = parseVnNumber(firstText(el, ["ThTien"]));
    const rateRaw = firstText(el, ["TSuat"]);
    const taxRate = isNoteLine && !rateRaw ? "" : normalizeVnTaxRate(rateRaw);
    const rawVat = parseVnNumber(firstText(el, ["TThue"]));

    let netPreTaxVnd = rawPreTax;
    if (isNoteLine) netPreTaxVnd = 0;
    else if (isDiscountLine) netPreTaxVnd = -Math.abs(rawPreTax);

    let netVatVnd = rawVat;
    if (isNoteLine) netVatVnd = 0;
    else if (isDiscountLine) netVatVnd = -Math.abs(rawVat);

    if (!isNoteLine) lineComputedPreTax += netPreTaxVnd;

    items.push({
      lineNo: Math.trunc(parseVnNumber(firstText(el, ["STT"]))) || i + 1,
      tchatCode,
      isPromoLine,
      isDiscountLine,
      isNoteLine,
      name: firstText(el, ["THHDVu"]),
      unit: firstText(el, ["DVTinh"]),
      qty: isNoteLine ? 0 : parseVnNumber(firstText(el, ["SLuong"])),
      unitPrice: isNoteLine ? 0 : parseVnNumber(firstText(el, ["DGia"])),
      preTaxVnd: netPreTaxVnd,
      netPreTaxVnd,
      taxRate,
      taxVnd: netVatVnd,
    });
  }

  const discountTotalVnd = parseVnNumber(firstText(ttoan, ["TgTCKTMai"]));
  const hasExplicitDiscountLine = items.some((it) => it.isDiscountLine);
  const tgTCThueText = firstText(ttoan, ["TgTCThue"]);
  const preTaxTotalVnd = tgTCThueText
    ? parseVnNumber(tgTCThueText)
    : lineComputedPreTax - (hasExplicitDiscountLine ? 0 : discountTotalVnd);
  const vatTotalVnd = parseVnNumber(firstText(ttoan, ["TgTThue"]));
  const tgTTTBSoText = firstText(ttoan, ["TgTTTBSo"]);
  const grandTotalVnd = tgTTTBSoText ? parseVnNumber(tgTTTBSoText) : preTaxTotalVnd + vatTotalVnd;

  const relatedTypeCode = firstText(tthdlquan, ["TCHDon"]);
  const relatedInvoice =
    tthdlquan && (relatedTypeCode || firstText(tthdlquan, ["SHDCLQuan"]))
      ? {
          action:
            relatedTypeCode === "1"
              ? "THAY_THE"
              : relatedTypeCode === "2"
                ? "DIEU_CHINH"
                : relatedTypeCode || "LIEN_QUAN",
          templateCode: firstText(tthdlquan, ["KHMSHDCLQuan"]),
          serial: firstText(tthdlquan, ["KHHDCLQuan"]),
          invoiceNo: firstText(tthdlquan, ["SHDCLQuan"]),
          issueDate: firstText(tthdlquan, ["NLHDCLQuan"]).slice(0, 10),
        }
      : null;

  const sellerSigNode = findFirstByLocalName(dscks, "NBan");
  const signatureMeta = {
    hasSellerSignature: Boolean(findFirstByLocalName(sellerSigNode || dscks, "SignatureValue") || findFirstByLocalName(sellerSigNode || dscks, "DigestValue")),
    digestValue: firstText(sellerSigNode || dscks, ["DigestValue"]),
    signingTime: firstText(sellerSigNode || dscks, ["SigningTime"]),
    ocspVerifiedOnline: false,
    disclaimer: OCSP_OFFLINE_DISCLAIMER,
  };

  const dedupeKey = `${sellerMst}|${templateCode}|${serial}|${invoiceNo}`.toUpperCase();

  return {
    ok: true,
    error: null,
    fileName,
    dedupeKey,
    isPosCashRegister: detectPosCashRegister(serial, invoiceTypeName),
    templateCode,
    serial,
    invoiceNo,
    issueDate,
    currency,
    sellerName,
    sellerMst,
    buyerName,
    buyerMst,
    buyerCccd,
    buyerBudgetCode,
    preTaxTotalVnd,
    discountTotalVnd,
    vatTotalVnd,
    grandTotalVnd,
    relatedInvoice,
    taxBreakdown: parseTaxRateTable(ttoan, items),
    signatureMeta,
    items,
  };
}

export function csvSafeCell(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "0";
  }
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function buildCsvWithUtf8Bom(rows) {
  return `\uFEFF${rows.map((row) => row.map(csvSafeCell).join(",")).join("\n")}`;
}

export function mergeVnEInvoiceBatch(
  rawEntries,
  { proUnlocked = false, freeLimit = 5, maxProLimit = 500 } = {}
) {
  const list = Array.isArray(rawEntries) ? rawEntries : [];
  const cap = proUnlocked ? Math.max(1, Math.trunc(maxProLimit)) : Math.max(1, Math.trunc(freeLimit));

  const seen = new Set();
  const validInvoices = [];
  const errors = [];
  let duplicateCount = 0;

  for (const entry of list) {
    const fileName = String(entry?.fileName || entry?.name || "");
    const xmlText = String(entry?.xmlText ?? entry?.text ?? "");
    const parsed = parseVnEInvoiceXml(xmlText, { fileName });
    if (!parsed.ok) {
      errors.push({ fileName, error: parsed.error });
      continue;
    }
    if (seen.has(parsed.dedupeKey)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(parsed.dedupeKey);
    validInvoices.push(parsed);
  }

  let preTaxTotalVnd = 0;
  let vatTotalVnd = 0;
  let grandTotalVnd = 0;
  let posInvoiceCount = 0;
  let adjustmentOrReplacementCount = 0;
  const taxBreakdown = {};

  for (const inv of validInvoices) {
    preTaxTotalVnd += inv.preTaxTotalVnd;
    vatTotalVnd += inv.vatTotalVnd;
    grandTotalVnd += inv.grandTotalVnd;
    if (inv.isPosCashRegister) posInvoiceCount += 1;
    if (inv.relatedInvoice) adjustmentOrReplacementCount += 1;

    for (const [rate, bucket] of Object.entries(inv.taxBreakdown)) {
      if (!taxBreakdown[rate]) taxBreakdown[rate] = { preTaxVnd: 0, taxVnd: 0 };
      taxBreakdown[rate].preTaxVnd += bucket.preTaxVnd;
      taxBreakdown[rate].taxVnd += bucket.taxVnd;
    }
  }

  const exportInvoices = validInvoices.slice(0, cap);
  const truncatedForFreeTier = !proUnlocked && validInvoices.length > cap;

  const summaryRows = [
    [
      "Ngay_Lap", "Mau_So", "Ky_Hieu", "So_HD", "Loai_HD", "HD_Lien_Quan",
      "MST_Nguoi_Ban", "Ten_Nguoi_Ban", "MST_Nguoi_Mua", "Tien_Chua_Thue", "Tien_Thue_GTGT", "Tong_Thanh_Toan",
    ],
  ];
  const lineRows = [
    [
      "Ngay_Lap", "Mau_So", "Ky_Hieu", "So_HD", "MST_Nguoi_Ban", "Ten_Nguoi_Ban",
      "Dong_STT", "Tinh_Chat_TChat", "Ten_Hang_Hoa_Dich_Vu", "Don_Vi", "So_Luong", "Don_Gia", "Thanh_Tien_Chua_Thue", "Thue_Suat",
    ],
  ];

  for (const inv of exportInvoices) {
    const relatedNote = inv.relatedInvoice
      ? `${inv.relatedInvoice.action}:${inv.relatedInvoice.serial}-${inv.relatedInvoice.invoiceNo}`
      : "";
    summaryRows.push([
      inv.issueDate, inv.templateCode, inv.serial, inv.invoiceNo,
      inv.isPosCashRegister ? "MTT_ND70" : "THONG_THUONG", relatedNote,
      inv.sellerMst, inv.sellerName, inv.buyerMst || inv.buyerCccd || "",
      inv.preTaxTotalVnd, inv.vatTotalVnd, inv.grandTotalVnd,
    ]);

    const lines = inv.items.length
      ? inv.items
      : [{ lineNo: 1, tchatCode: 1, name: "Tổng hợp hóa đơn", unit: "", qty: 1, unitPrice: inv.preTaxTotalVnd, preTaxVnd: inv.preTaxTotalVnd, taxRate: "" }];
    for (const ln of lines) {
      lineRows.push([
        inv.issueDate, inv.templateCode, inv.serial, inv.invoiceNo,
        inv.sellerMst, inv.sellerName, ln.lineNo, ln.tchatCode, ln.name,
        ln.unit, ln.qty, ln.unitPrice, ln.preTaxVnd, ln.taxRate,
      ]);
    }
  }

  return {
    totalInputFiles: list.length,
    validCount: validInvoices.length,
    exportedCount: exportInvoices.length,
    truncatedForFreeTier,
    duplicateCount,
    errorCount: errors.length,
    errors,
    posInvoiceCount,
    adjustmentOrReplacementCount,
    preTaxTotalVnd,
    vatTotalVnd,
    grandTotalVnd,
    taxBreakdown,
    invoices: validInvoices,
    summaryCsvBom: buildCsvWithUtf8Bom(summaryRows),
    linesCsvBom: buildCsvWithUtf8Bom(lineRows),
  };
}

export function reconcileEcommerceNd117({
  grossSalesVnd = 0,
  refundAndCancelVnd = 0,
  platformFeeRatePct = 15,
  adsAndAffRatePct = 8,
  platformVatWithheldRatePct = 1.0,
  platformPitWithheldRatePct = 0.5,
  cogsInputVnd = 0,
  packagingAndOpsVnd = 0,
  xmlInputSummary = null,
} = {}) {
  const gross = Math.max(0, Number(grossSalesVnd) || 0);
  const refunded = Math.max(0, Math.min(gross, Number(refundAndCancelVnd) || 0));
  const taxableRevenueVnd = gross - refunded;

  const feePct = Math.max(0, Number(platformFeeRatePct) || 0);
  const adsPct = Math.max(0, Number(adsAndAffRatePct) || 0);
  const vatRatePct = Math.max(0, Number(platformVatWithheldRatePct) || 0);
  const pitRatePct = Math.max(0, Number(platformPitWithheldRatePct) || 0);

  const platformFeesVnd = Math.round((taxableRevenueVnd * feePct) / 100);
  const adsAndAffVnd = Math.round((taxableRevenueVnd * adsPct) / 100);
  const vatWithheldVnd = Math.round((taxableRevenueVnd * vatRatePct) / 100);
  const pitWithheldVnd = Math.round((taxableRevenueVnd * pitRatePct) / 100);
  const totalNd117TaxWithheldVnd = vatWithheldVnd + pitWithheldVnd;

  const cogsVnd = Math.max(0, Number(cogsInputVnd) || 0);
  const opsVnd = Math.max(0, Number(packagingAndOpsVnd) || 0);
  const payoutBeforeCogsVnd = taxableRevenueVnd - platformFeesVnd - adsAndAffVnd - totalNd117TaxWithheldVnd;
  const netProfitVnd = payoutBeforeCogsVnd - cogsVnd - opsVnd;
  const netMarginPct = taxableRevenueVnd > 0 ? Number(((netProfitVnd / taxableRevenueVnd) * 100).toFixed(2)) : 0;

  const totalPctRatio = (feePct + adsPct + vatRatePct + pitRatePct) / 100;
  const breakEvenPriceFactor = totalPctRatio < 1 ? Number((1 / (1 - totalPctRatio)).toFixed(4)) : null;

  const documentedPreTaxCostVnd = Math.max(0, Number(xmlInputSummary?.preTaxTotalVnd) || 0);
  const documentedInputVatVnd = Math.max(0, Number(xmlInputSummary?.vatTotalVnd) || 0);
  const totalDirectCostVnd = cogsVnd + opsVnd;
  const missingInputInvoiceGapVnd = Math.max(0, totalDirectCostVnd - documentedPreTaxCostVnd);

  return {
    taxableRevenueVnd,
    refundedVnd: refunded,
    platformFeesVnd,
    adsAndAffVnd,
    vatWithheldVnd,
    pitWithheldVnd,
    totalNd117TaxWithheldVnd,
    payoutBeforeCogsVnd,
    totalDirectCostVnd,
    netProfitVnd,
    netMarginPct,
    isLossMaking: netProfitVnd < 0,
    breakEvenPriceFactor,
    documentedPreTaxCostVnd,
    documentedInputVatVnd,
    missingInputInvoiceGapVnd,
    invoiceCoveragePct:
      totalDirectCostVnd > 0
        ? Number(Math.min(100, (documentedPreTaxCostVnd / totalDirectCostVnd) * 100).toFixed(1))
        : 100,
  };
}

export function generateUniqueHd58OrderCode(productTag = "XML", randomBytes = null) {
  const tag = String(productTag || "").trim().toUpperCase();
  if (!HD58_PRODUCT_TAG_SET.has(tag)) {
    throw createTaggedError("INVALID_PRODUCT_TAG", `productTag chỉ hỗ trợ: ${HD58_PRODUCT_TAGS.join(", ")}.`);
  }

  let bytes;
  if (randomBytes) {
    bytes = toUint8Array(randomBytes);
    if (bytes.length < 6) {
      throw createTaggedError("INSUFFICIENT_ENTROPY", "Cần tối thiểu 6 byte ngẫu nhiên để sinh mã đơn.");
    }
  } else {
    if (!globalThis.crypto?.getRandomValues) {
      throw createTaggedError("WEB_CRYPTO_UNAVAILABLE", "Không có Web Crypto getRandomValues().");
    }
    bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  }

  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += CROCKFORD_SAFE_ALPHABET[bytes[i] % CROCKFORD_SAFE_ALPHABET.length];
  }
  return `HD58${tag}${suffix}`;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64Url) {
  if (!/^[A-Za-z0-9_-]+$/.test(b64Url)) return null;
  const padded = b64Url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64Url.length + 3) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function signHmacSha256Base64Url(secret, message) {
  if (!globalThis.crypto?.subtle) {
    throw createTaggedError("WEB_CRYPTO_UNAVAILABLE", "Cần Web Crypto subtle để ký HMAC-SHA256.");
  }
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    UTF8_ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", key, UTF8_ENCODER.encode(message));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function issueT0EntitlementToken(
  { orderCode, productTag, paidVnd, expSeconds = null, nowSeconds = Math.floor(Date.now() / 1000) } = {},
  hmacSecret
) {
  const secret = String(hmacSecret || "").trim();
  if (!secret) throw createTaggedError("MISSING_HMAC_SECRET", "Thiếu khóa bí mật HMAC để cấp token mở khóa.");
  const cleanOrderCode = String(orderCode || "").trim().toUpperCase();
  if (!/^HD[A-Z0-9]{4,28}$/.test(cleanOrderCode)) {
    throw createTaggedError("INVALID_ORDER_CODE", "Mã đơn hàng phải theo định dạng ^HD[A-Z0-9]{4,28}$.");
  }
  const cleanTag = String(productTag || "").trim().toUpperCase();
  if (!HD58_PRODUCT_TAG_SET.has(cleanTag)) {
    throw createTaggedError("INVALID_PRODUCT_TAG", `productTag phải thuộc ${HD58_PRODUCT_TAGS.join(", ")}.`);
  }
  const paid = Math.trunc(Number(paidVnd) || 0);
  if (paid < 1000) throw createTaggedError("INVALID_PAID_AMOUNT", "Số tiền thanh toán tối thiểu là 1.000 VNĐ.");

  const payload = {
    v: 1,
    orderCode: cleanOrderCode,
    productTag: cleanTag,
    paidVnd: paid,
    iat: Math.trunc(Number(nowSeconds) || Math.floor(Date.now() / 1000)),
    ...(expSeconds != null ? { exp: Math.trunc(Number(expSeconds)) } : {}),
  };

  const payloadB64 = bytesToBase64Url(UTF8_ENCODER.encode(JSON.stringify(payload)));
  const unsigned = `HD58PRO.${payloadB64}`;
  const sigB64 = await signHmacSha256Base64Url(secret, unsigned);
  return `${unsigned}.${sigB64}`;
}

export async function verifyT0EntitlementToken(
  token,
  hmacSecret,
  {
    expectedOrderCode = "",
    expectedProductTag = "",
    minPaidVnd = 0,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = {}
) {
  const secret = String(hmacSecret || "").trim();
  if (!secret) return { valid: false, error: "MISSING_HMAC_SECRET", claims: null };
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== "HD58PRO" || !parts[1] || !parts[2]) {
    return { valid: false, error: "MALFORMED_TOKEN", claims: null };
  }

  const expectedSig = await signHmacSha256Base64Url(secret, `${parts[0]}.${parts[1]}`);
  if (!timingSafeEqualStrings(parts[2], expectedSig)) {
    return { valid: false, error: "INVALID_TOKEN_SIGNATURE", claims: null };
  }

  const rawPayloadBytes = base64UrlToBytes(parts[1]);
  if (!rawPayloadBytes) return { valid: false, error: "INVALID_TOKEN_PAYLOAD", claims: null };

  let claims;
  try {
    claims = JSON.parse(UTF8_DECODER.decode(rawPayloadBytes));
  } catch {
    return { valid: false, error: "INVALID_TOKEN_JSON", claims: null };
  }

  if (claims.exp != null && Number(claims.exp) < nowSeconds) return { valid: false, error: "TOKEN_EXPIRED", claims: null };
  const cleanExpectedCode = String(expectedOrderCode || "").trim().toUpperCase();
  if (cleanExpectedCode && claims.orderCode !== cleanExpectedCode) {
    return { valid: false, error: "ORDER_CODE_MISMATCH", claims: null };
  }
  const cleanExpectedTag = String(expectedProductTag || "").trim().toUpperCase();
  if (cleanExpectedTag && claims.productTag !== cleanExpectedTag) {
    return { valid: false, error: "PRODUCT_TAG_MISMATCH", claims: null };
  }
  if (Number(claims.paidVnd || 0) < Math.max(0, Number(minPaidVnd) || 0)) {
    return { valid: false, error: "INSUFFICIENT_PAYMENT_AMOUNT", claims: null };
  }

  return { valid: true, error: null, claims };
}

export function buildGumroadVerifyBody({
  productId,
  productPermalink = "",
  licenseKey,
  isFirstActivation = false,
} = {}) {
  if (String(productPermalink || "").trim()) {
    throw createTaggedError(
      "GUMROAD_PRODUCT_ID_REQUIRED",
      "Không dùng product_permalink cho sản phẩm tạo sau 09/01/2023; bắt buộc truyền productId."
    );
  }
  const cleanPid = String(productId || "").trim();
  const cleanKey = String(licenseKey || "").trim();
  if (!cleanPid) throw createTaggedError("GUMROAD_PRODUCT_ID_REQUIRED", "Thiếu productId của Gumroad.");
  if (!cleanKey) throw createTaggedError("MISSING_LICENSE_KEY", "Thiếu mã licenseKey cần xác thực.");

  const params = new URLSearchParams();
  params.set("product_id", cleanPid);
  params.set("license_key", cleanKey);
  params.set("increment_uses_count", isFirstActivation ? "true" : "false");
  return params.toString();
}

export function evaluateGumroadLicenseResponse(apiJson, { expectedProductId = "" } = {}) {
  if (!apiJson || apiJson.success !== true || !apiJson.purchase || typeof apiJson.purchase !== "object") {
    return { ok: false, error: "INVALID_OR_NOT_FOUND_LICENSE", uses: 0, productId: null };
  }

  const p = apiJson.purchase;
  if (p.refunded === true) {
    return { ok: false, error: "LICENSE_REFUNDED", uses: Number(apiJson.uses) || 0, productId: p.product_id || null };
  }
  if (p.chargebacked === true) {
    return { ok: false, error: "LICENSE_CHARGEBACKED", uses: Number(apiJson.uses) || 0, productId: p.product_id || null };
  }
  if (p.disputed === true) {
    return { ok: false, error: "LICENSE_DISPUTED", uses: Number(apiJson.uses) || 0, productId: p.product_id || null };
  }

  const cleanExpectedPid = String(expectedProductId || "").trim();
  if (cleanExpectedPid && String(p.product_id || "") !== cleanExpectedPid) {
    return { ok: false, error: "GUMROAD_PRODUCT_ID_MISMATCH", uses: Number(apiJson.uses) || 0, productId: p.product_id || null };
  }

  return {
    ok: true,
    error: null,
    uses: Number(apiJson.uses) || 0,
    productId: p.product_id || null,
    saleId: p.sale_id || null,
    createdAt: p.created_at || null,
  };
}

const ALLOWED_SHOPEE_HOSTS = new Set(["shopee.vn", "www.shopee.vn", "s.shopee.vn", "shp.ee"]);

const DABO_BOUNTY_DOMAINS = Object.freeze([
  "clustly.ai",
  "bountybook.ai",
  "taskmarket.dev",
  "market.daydreams.systems",
  "fastlance.vn",
  "workway.vn",
  "lemonsqueezy.com",
  "sharecode.vn",
]);

const RCE_RISK_PATTERNS = [
  /curl\s+[^|\n]*\|\s*(?:sh|bash|zsh)\b/i,
  /\biex\s*\(/i,
  /taskmarket-job\.mjs/i,
  /--check\b.*\b(?:node|npx|python)\b/i,
  /\b(?:private\s*key|seed\s*phrase|mnemonic)\b/i,
];

const HONEYPOT_PATTERNS = [
  /\brecount_[a-z0-9_]+/i,
  /\bagent-conformance-quarantine\b/i,
  /\bprotocol-conformance-relay\b/i,
  /\bsolve\s+(?:the\s+)?captcha\b/i,
];

function normalizeHeaderKey(header) {
  return String(header || "")
    .replace(/^\uFEFF/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function detectCsvDelimiter(headerLine) {
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && Object.hasOwn(counts, ch)) {
      counts[ch] += 1;
    }
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","] && counts["\t"] >= counts[";"]) return "\t";
  return ",";
}

function parseCsvMatrix(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) return [];
  const firstBreak = text.indexOf("\n");
  const firstLine = firstBreak === -1 ? text : text.slice(0, firstBreak);
  const delimiter = detectCsvDelimiter(firstLine);

  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function parseSettlementVndAmount(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const clean = String(raw ?? "").trim().replace(/\s+/g, "");
  if (!clean) return 0;
  if (/^[+-]?\d{1,3}(?:[.,]\d{3})+$/.test(clean) || /^\(\d{1,3}(?:[.,]\d{3})+\)$/.test(clean)) {
    return parseVnNumber(clean.replace(/[.,]/g, ""));
  }
  return parseVnNumber(clean);
}

function resolveSettlementColumnMap(headers) {
  const normHeaders = headers.map(normalizeHeaderKey);
  const findIdx = (patterns) => normHeaders.findIndex((h) => patterns.some((re) => re.test(h)));

  return {
    orderId: findIdx([/^ma don hang$/, /^order id$/, /^ma giao dich$/]),
    status: findIdx([/trang thai/, /order status/, /status/]),
    sku: findIdx([/^ma sku$/, /sku phan loai/, /seller sku/, /^sku$/]),
    grossSales: findIdx([/tong gia ban/, /tong so tien/, /gia san pham/, /gross/, /tong tien hang/]),
    netPayout: findIdx([/tong tien da thanh toan/, /so tien ve vi/, /net payout/, /doanh thu don hang/, /tien thuc nhan/]),
    fixedFee: findIdx([/phi co dinh/, /commission fee/, /hoa hong san/]),
    paymentFee: findIdx([/phi thanh toan/, /phi xu ly giao dich/, /transaction fee/, /payment fee/]),
    serviceFee: findIdx([/phi dich vu/, /service fee/, /voucher xtra/, /freeship xtra/]),
    infraFee: findIdx([/phi ha tang/, /infrastructure fee/]),
    taxWithheld: findIdx([/thue khau tru/, /thue gtgt/, /thue tncn/, /withholding tax/, /nd 117/]),
    returnFee: findIdx([/phi hoan/, /phi tra hang/, /cuoc van chuyen tra hang/, /return shipping fee/]),
  };
}

/**
 * Phân tích báo cáo quyết toán ví sàn Shopee/TikTok (`CSV` tách `,`/`;`/`\t`, có BOM/ngoặc kép),
 * bóc từng đơn làm âm ví (`< 0đ`), đơn phí vượt trần và tổng thuế đã khấu trừ theo `NĐ 117/2025`.
 */
export function parseEcommerceSettlementCsv(csvText, { maxFeeAlertPct = 28 } = {}) {
  const matrix = parseCsvMatrix(csvText);
  if (matrix.length < 2) {
    return {
      ok: false,
      error: "EMPTY_OR_MISSING_ROWS",
      orderCount: 0,
      cancelledCount: 0,
      orders: [],
      negativeNetOrders: [],
      feeOverchargeOrders: [],
      totals: {
        grossSalesVnd: 0,
        netPayoutVnd: 0,
        fixedFeeVnd: 0,
        paymentFeeVnd: 0,
        serviceFeeVnd: 0,
        infraFeeVnd: 0,
        returnFeeVnd: 0,
        totalPlatformFeesVnd: 0,
        taxWithheldVnd: 0,
        negativeLossVnd: 0,
      },
    };
  }

  const col = resolveSettlementColumnMap(matrix[0]);
  if (col.orderId === -1 && col.grossSales === -1 && col.netPayout === -1) {
    return {
      ok: false,
      error: "UNRECOGNIZED_SETTLEMENT_HEADERS",
      orderCount: 0,
      cancelledCount: 0,
      orders: [],
      negativeNetOrders: [],
      feeOverchargeOrders: [],
      totals: {
        grossSalesVnd: 0,
        netPayoutVnd: 0,
        fixedFeeVnd: 0,
        paymentFeeVnd: 0,
        serviceFeeVnd: 0,
        infraFeeVnd: 0,
        returnFeeVnd: 0,
        totalPlatformFeesVnd: 0,
        taxWithheldVnd: 0,
        negativeLossVnd: 0,
      },
    };
  }

  const seenOrders = new Set();
  const orders = [];
  const negativeNetOrders = [];
  const feeOverchargeOrders = [];
  let cancelledCount = 0;

  const totals = {
    grossSalesVnd: 0,
    netPayoutVnd: 0,
    fixedFeeVnd: 0,
    paymentFeeVnd: 0,
    serviceFeeVnd: 0,
    infraFeeVnd: 0,
    returnFeeVnd: 0,
    totalPlatformFeesVnd: 0,
    taxWithheldVnd: 0,
    negativeLossVnd: 0,
  };

  for (let i = 1; i < matrix.length; i += 1) {
    const row = matrix[i];
    const orderId = col.orderId >= 0 ? String(row[col.orderId] || "").trim() : `ROW_${i}`;
    if (!orderId || seenOrders.has(orderId)) continue;
    seenOrders.add(orderId);

    const status = col.status >= 0 ? String(row[col.status] || "").trim() : "";
    const normStatus = normalizeHeaderKey(status);
    const isCancelledNoShip = /\bhuy\b|\bcancel\b/.test(normStatus) && !/hoan|tra hang|return/.test(normStatus);
    if (isCancelledNoShip) {
      cancelledCount += 1;
      continue;
    }

    const grossSalesVnd = Math.max(0, parseSettlementVndAmount(col.grossSales >= 0 ? row[col.grossSales] : 0));
    const fixedFeeVnd = Math.abs(parseSettlementVndAmount(col.fixedFee >= 0 ? row[col.fixedFee] : 0));
    const paymentFeeVnd = Math.abs(parseSettlementVndAmount(col.paymentFee >= 0 ? row[col.paymentFee] : 0));
    const serviceFeeVnd = Math.abs(parseSettlementVndAmount(col.serviceFee >= 0 ? row[col.serviceFee] : 0));
    const infraFeeVnd = Math.abs(parseSettlementVndAmount(col.infraFee >= 0 ? row[col.infraFee] : 0));
    const taxWithheldVnd = Math.abs(parseSettlementVndAmount(col.taxWithheld >= 0 ? row[col.taxWithheld] : 0));
    const returnFeeVnd = Math.abs(parseSettlementVndAmount(col.returnFee >= 0 ? row[col.returnFee] : 0));

    const totalFeesVnd = fixedFeeVnd + paymentFeeVnd + serviceFeeVnd + infraFeeVnd + returnFeeVnd;
    const rawNet = col.netPayout >= 0 && String(row[col.netPayout] || "").trim() !== ""
      ? parseSettlementVndAmount(row[col.netPayout])
      : grossSalesVnd - totalFeesVnd - taxWithheldVnd;

    const feeRatePct = grossSalesVnd > 0 ? Number(((totalFeesVnd / grossSalesVnd) * 100).toFixed(2)) : 0;
    const sku = col.sku >= 0 ? String(row[col.sku] || "").trim() : "";

    const record = {
      orderId,
      sku,
      status,
      grossSalesVnd,
      fixedFeeVnd,
      paymentFeeVnd,
      serviceFeeVnd,
      infraFeeVnd,
      returnFeeVnd,
      totalFeesVnd,
      taxWithheldVnd,
      netPayoutVnd: rawNet,
      feeRatePct,
    };
    orders.push(record);

    totals.grossSalesVnd += grossSalesVnd;
    totals.netPayoutVnd += rawNet;
    totals.fixedFeeVnd += fixedFeeVnd;
    totals.paymentFeeVnd += paymentFeeVnd;
    totals.serviceFeeVnd += serviceFeeVnd;
    totals.infraFeeVnd += infraFeeVnd;
    totals.returnFeeVnd += returnFeeVnd;
    totals.totalPlatformFeesVnd += totalFeesVnd;
    totals.taxWithheldVnd += taxWithheldVnd;

    if (rawNet < 0) {
      negativeNetOrders.push(record);
      totals.negativeLossVnd += Math.abs(rawNet);
    }
    if (grossSalesVnd > 0 && feeRatePct > maxFeeAlertPct) {
      feeOverchargeOrders.push(record);
    }
  }

  return {
    ok: true,
    error: null,
    orderCount: orders.length,
    cancelledCount,
    orders,
    negativeNetOrders,
    feeOverchargeOrders,
    totals,
  };
}

/**
 * Đối soát chéo Quyết toán ví sàn (`parseEcommerceSettlementCsv`) với Lô hóa đơn `.xml`/`.zip` (`mergeVnEInvoiceBatch`),
 * tách riêng hóa đơn phí dịch vụ sàn và hóa đơn hàng hóa đầu vào để xuất phụ lục kê khai `01-2/BK-HĐKD` (`UTF-8 BOM`).
 */
export function crossCheckSettlementWithXmlBatch(
  settlement,
  xmlBatchSummary,
  {
    platformSellerKeywords = ["shopee", "tiktok", "lazada", "tiki"],
    expectedNd117RatePct = 1.5,
  } = {}
) {
  const sTotals = settlement?.totals || {};
  const invoices = Array.isArray(xmlBatchSummary?.invoices) ? xmlBatchSummary.invoices : [];
  const kws = platformSellerKeywords.map((k) => String(k || "").trim().toLowerCase()).filter(Boolean);

  let billedPlatformFeesVnd = 0;
  let billedGoodsCostVnd = 0;
  let totalInputVatVnd = 0;

  for (const inv of invoices) {
    const sellerLower = String(inv?.sellerName || "").toLowerCase();
    const isPlatformFeeInvoice = kws.some((kw) => sellerLower.includes(kw));
    if (isPlatformFeeInvoice) {
      billedPlatformFeesVnd += Number(inv?.grandTotalVnd) || 0;
    } else {
      billedGoodsCostVnd += Number(inv?.preTaxTotalVnd) || 0;
    }
    totalInputVatVnd += Number(inv?.vatTotalVnd) || 0;
  }

  const grossSalesVnd = Number(sTotals.grossSalesVnd) || 0;
  const totalPlatformFeesVnd = Number(sTotals.totalPlatformFeesVnd) || 0;
  const actualTaxWithheldVnd = Number(sTotals.taxWithheldVnd) || 0;
  const rawRate = expectedNd117RatePct ?? 1.5;
  const expectedNd117TaxVnd = Math.round((grossSalesVnd * (Number.isFinite(Number(rawRate)) ? Number(rawRate) : 1.5)) / 100);
  const nd117WithholdingDiffVnd = actualTaxWithheldVnd - expectedNd117TaxVnd;
  const unbilledPlatformFeeGapVnd = Math.max(0, totalPlatformFeesVnd - billedPlatformFeesVnd);

  const ledgerRows = [
    ["Hang_Muc_Ke_Khai_01_CNKD", "Gia_Tri_VND", "Ghi_Chu_Doi_Soat"],
    ["Doanh_thu_ban_hang_giao_thanh_cong", grossSalesVnd, `So don: ${settlement?.orderCount || 0}`],
    ["Tong_phi_san_va_hoan_hang", totalPlatformFeesVnd, `Hoa don phi san da tai XML: ${billedPlatformFeesVnd} VND`],
    ["Chenh_lech_thieu_hoa_don_phi_san", unbilledPlatformFeeGapVnd, unbilledPlatformFeeGapVnd > 0 ? "CAN TAI THEM XML PHI SAN" : "DA DU CHUNG TU"],
    ["Thue_ND117_thuc_tru_tren_san", actualTaxWithheldVnd, `Du tinh 1.5%: ${expectedNd117TaxVnd} VND (chenh ${nd117WithholdingDiffVnd})`],
    ["Gia_von_nhap_hang_co_hoa_don_XML", billedGoodsCostVnd, `Thue GTGT dau vao hop le: ${totalInputVatVnd} VND`],
    ["So_tien_thuc_ve_vi_san", Number(sTotals.netPayoutVnd) || 0, `Don am vi: ${settlement?.negativeNetOrders?.length || 0}`],
  ];

  return {
    orderCount: settlement?.orderCount || 0,
    negativeNetOrderCount: settlement?.negativeNetOrders?.length || 0,
    negativeLossVnd: Number(sTotals.negativeLossVnd) || 0,
    feeOverchargeCount: settlement?.feeOverchargeOrders?.length || 0,
    grossSalesVnd,
    totalPlatformFeesVnd,
    billedPlatformFeesVnd,
    unbilledPlatformFeeGapVnd,
    actualTaxWithheldVnd,
    expectedNd117TaxVnd,
    nd117WithholdingDiffVnd,
    billedGoodsCostVnd,
    totalInputVatVnd,
    declaration01CnkdCsvBom: `\uFEFF${ledgerRows.map((r) => r.map(csvSafeCell).join(",")).join("\n")}`,
  };
}

/**
 * Bộ xử lý giao thức `MCP Streamable-HTTP` (`JSON-RPC 2.0`, `2025-11-25`) không trạng thái cho Worker `radar-day-gia`:
 * cho phép mọi client Cursor/Claude dùng miễn phí trong ngưỡng (`freeLimit`) và dẫn luồng nâng cấp `VietQR T+0`/`Gumroad`.
 */
export function handleStatelessMcpJsonRpc(
  payload,
  {
    serverName = "hd58-vn-seller-tax-mcp",
    serverVersion = "1.0.0",
    checkoutVietQrUrl = "https://thanvantuan.github.io/cong-cu-chu-shop-2026/tinh-phi-san-shopee-2026.html",
    checkoutGumroadUrl = "https://hd58devtools.gumroad.com/l/vn-einvoice-xml-pro",
    freeCsvRowLimit = 10,
    isProAuthorized = false,
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.jsonrpc !== "2.0") {
    return {
      httpStatus: 400,
      body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." } },
    };
  }

  if (!Object.hasOwn(payload, "id") || payload.id === undefined) {
    return { httpStatus: 204, body: null };
  }

  const id = payload.id;
  const method = String(payload.method || "");

  if (method === "initialize") {
    return {
      httpStatus: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: serverName, version: serverVersion },
        },
      },
    };
  }

  if (method === "ping") {
    return { httpStatus: 200, body: { jsonrpc: "2.0", id, result: {} } };
  }

  if (method === "tools/list") {
    return {
      httpStatus: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "reconcile_shopee_nd117_csv",
              description:
                "Parse Shopee/TikTok settlement CSV, detect negative-margin & fee-overcharge orders, and verify ND 117/2025 1.5% withholding.",
              inputSchema: {
                type: "object",
                properties: {
                  csvText: { type: "string", description: "Raw settlement CSV text." },
                  maxFeeAlertPct: { type: "number", default: 28 },
                },
                required: ["csvText"],
              },
            },
            {
              name: "estimate_sku_nd117_break_even",
              description:
                "Calculate net profit and minimum break-even price for a Vietnam Shopee/TikTok SKU under 2026 platform fees and ND 117/2025.",
              inputSchema: {
                type: "object",
                properties: {
                  salePriceVnd: { type: "number" },
                  costPriceVnd: { type: "number" },
                  fixedFeePct: { type: "number", default: 10 },
                  paymentFeePct: { type: "number", default: 6 },
                  serviceFeePct: { type: "number", default: 2 },
                  infraFeeVnd: { type: "number", default: 3000 },
                  nd117TaxPct: { type: "number", default: 1.5 },
                },
                required: ["salePriceVnd", "costPriceVnd"],
              },
            },
            {
              name: "check_einvoice_xml_summary",
              description:
                "Validate one Vietnam QD 1450/ND 70 e-invoice XML offline (XXE-safe, isolates buyer MST, computes tax summary & OCSP disclaimer).",
              inputSchema: {
                type: "object",
                properties: { xmlText: { type: "string" }, fileName: { type: "string" } },
                required: ["xmlText"],
              },
            },
            {
              name: "get_upgrade_checkout_urls",
              description:
                "Generate a collision-free HD58 VietQR T+0 order code and Gumroad checkout links to unlock unlimited pro batches.",
              inputSchema: {
                type: "object",
                properties: {
                  productTag: { type: "string", enum: ["XML", "SEO", "SKU", "BOT"], default: "XML" },
                },
              },
            },
          ],
        },
      },
    };
  }

  if (method === "tools/call") {
    const toolName = String(payload.params?.name || "");
    const args = payload.params?.arguments || {};

    if (toolName === "check_einvoice_xml_summary") {
      const parsedXml = parseVnEInvoiceXml(String(args.xmlText || ""), { fileName: String(args.fileName || "") });
      return {
        httpStatus: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(parsedXml) }],
            isError: !parsedXml.ok,
          },
        },
      };
    }

    if (toolName === "get_upgrade_checkout_urls") {
      const requestedTag = String(args.productTag || "XML").trim().toUpperCase();
      const safeTag = ["XML", "SEO", "SKU", "BOT"].includes(requestedTag) ? requestedTag : "XML";
      const orderCode = generateUniqueHd58OrderCode(safeTag);
      return {
        httpStatus: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  orderCode,
                  productTag: safeTag,
                  vietQrPageUrl: checkoutVietQrUrl,
                  gumroadUrl: checkoutGumroadUrl,
                }),
              },
            ],
            isError: false,
          },
        },
      };
    }

    if (toolName === "estimate_sku_nd117_break_even") {
      const price = Math.max(0, Number(args.salePriceVnd) || 0);
      const cost = Math.max(0, Number(args.costPriceVnd) || 0);
      const infra = Math.max(0, Number(args.infraFeeVnd ?? 3000) || 0);
      const pctSum =
        (Math.max(0, Number(args.fixedFeePct ?? 10) || 0) +
          Math.max(0, Number(args.paymentFeePct ?? 6) || 0) +
          Math.max(0, Number(args.serviceFeePct ?? 2) || 0) +
          Math.max(0, Number(args.nd117TaxPct ?? 1.5) || 0)) /
        100;
      const netVnd = Math.round(price * (1 - pctSum) - infra - cost);
      const breakEvenVnd = pctSum < 1 ? Math.ceil((cost + infra) / (1 - pctSum)) : null;

      return {
        httpStatus: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  salePriceVnd: price,
                  costPriceVnd: cost,
                  totalVariablePct: Number((pctSum * 100).toFixed(2)),
                  infraFeeVnd: infra,
                  netProfitVnd: netVnd,
                  breakEvenPriceVnd: breakEvenVnd,
                  isLoss: netVnd < 0,
                }),
              },
            ],
            isError: false,
          },
        },
      };
    }

    if (toolName === "reconcile_shopee_nd117_csv") {
      const feeCap = args.maxFeeAlertPct ?? 28;
      const parsed = parseEcommerceSettlementCsv(String(args.csvText || ""), {
        maxFeeAlertPct: Number.isFinite(Number(feeCap)) ? Number(feeCap) : 28,
      });
      if (!parsed.ok) {
        return {
          httpStatus: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ ok: false, error: parsed.error }) }],
              isError: true,
            },
          },
        };
      }

      const overLimit = !isProAuthorized && parsed.orderCount > freeCsvRowLimit;
      const summary = {
        ok: true,
        tier: isProAuthorized ? "PRO" : "FREE_PREVIEW",
        totalOrdersInCsv: parsed.orderCount,
        previewCap: isProAuthorized ? parsed.orderCount : freeCsvRowLimit,
        truncated: overLimit,
        negativeNetOrderCount: parsed.negativeNetOrders.length,
        feeOverchargeCount: parsed.feeOverchargeOrders.length,
        totals: parsed.totals,
        negativeNetSample: (overLimit ? parsed.negativeNetOrders.slice(0, 3) : parsed.negativeNetOrders).map((o) => ({
          orderId: o.orderId,
          sku: o.sku,
          netPayoutVnd: o.netPayoutVnd,
          feeRatePct: o.feeRatePct,
        })),
        ...(overLimit
          ? {
              upgradePrompt: {
                message: `Free MCP preview is capped at ${freeCsvRowLimit} orders; unlock unlimited settlement + XML cross-check via VietQR T+0 or Gumroad.`,
                vietQrUrl: checkoutVietQrUrl,
                gumroadUrl: checkoutGumroadUrl,
              },
            }
          : {}),
      };

      return {
        httpStatus: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(summary) }], isError: false },
        },
      };
    }

    return {
      httpStatus: 200,
      body: { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${toolName}` } },
    };
  }

  return {
    httpStatus: 200,
    body: { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } },
  };
}

/**
 * Tạo bản kê khai chuẩn `Official MCP Registry` (`2025-12-11/server.schema.json`) để đẩy server công khai lên `registry.modelcontextprotocol.io`.
 */
export function buildOfficialMcpRegistryManifest({
  name = "io.github.thanvantuan/vn-seller-nd117-xml-mcp",
  title = "Vietnam E-Invoice XML & E-Commerce ND 117 Settlement MCP",
  description = "Stateless toolset to audit Vietnam Shopee/TikTok settlement CSVs under ND 117/2025 and estimate SKU break-even pricing.",
  version = "1.0.0",
  remoteMcpUrl = "https://radar-day-gia.radardaygia.workers.dev/mcp",
  repositoryUrl = "https://github.com/thanvantuan/llms-txt-seo-auditor",
} = {}) {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    name,
    title,
    description,
    version,
    websiteUrl: repositoryUrl,
    repository: { url: repositoryUrl, source: "github" },
    remotes: [{ type: "streamable-http", url: remoteMcpUrl }],
  };
}

function rewriteSafeShopeeAffiliateUrl(rawUrl, kocAffiliateId) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return null;
  if (!ALLOWED_SHOPEE_HOSTS.has(parsed.hostname.toLowerCase())) return null;

  parsed.searchParams.set("utm_source", `an_${kocAffiliateId}`);
  parsed.searchParams.set("utm_medium", "affiliates");
  parsed.searchParams.set("utm_campaign", "hd58_koc_trial_48h");
  return parsed.toString();
}

/**
 * Tạo gói dùng thử `48 giờ` gắn sẵn `affiliate_id` của KOC (`utm_source=an_<id>`) + thông báo hết hạn thanh toán `450k` (`HD58BOT`).
 */
export function buildB2kKocTrialPreviewPackage({
  kocName,
  kocAffiliateId,
  deals = [],
  monthlyPriceVnd = 450000,
  trialHours = 48,
} = {}) {
  const cleanName = String(kocName || "").trim();
  const cleanAffId = String(kocAffiliateId || "").trim();
  if (!cleanName) throw new Error("INVALID_KOC_NAME: Thiếu tên KOC/kênh cần dựng mẫu.");
  if (!/^\d{5,20}$/.test(cleanAffId)) {
    throw new Error("INVALID_KOC_AFFILIATE_ID: affiliate_id Shopee phải gồm 5..20 chữ số.");
  }

  const formattedDeals = [];
  const rejectedUrls = [];

  for (const deal of Array.isArray(deals) ? deals : []) {
    const safeUrl = rewriteSafeShopeeAffiliateUrl(deal?.url, cleanAffId);
    if (!safeUrl) {
      rejectedUrls.push(String(deal?.url || ""));
      continue;
    }
    const salePriceVnd = Math.max(0, Number(deal?.salePriceVnd) || 0);
    const listPriceVnd = Math.max(salePriceVnd, Number(deal?.listPriceVnd) || salePriceVnd);
    const discountPct = listPriceVnd > 0 ? Math.round(((listPriceVnd - salePriceVnd) / listPriceVnd) * 100) : 0;

    formattedDeals.push({
      title: String(deal?.title || "Sản phẩm Shopee Mall").trim().slice(0, 120),
      salePriceVnd,
      listPriceVnd,
      discountPct,
      affiliateUrl: safeUrl,
    });
  }

  const lines = [
    `[DÙNG THỬ ${trialHours}H] BẢN TIN KÈO ĐÁY RIÊNG CHO ${cleanName} (Mã Aff: an_${cleanAffId})`,
    ...formattedDeals.map(
      (d, idx) =>
        `${idx + 1}. ${d.title} — ${d.salePriceVnd.toLocaleString("vi-VN")}đ (-${d.discountPct}%) -> ${d.affiliateUrl}`
    ),
    `---`,
    `Toàn bộ click từ bản tin này đi thẳng về ví Affiliate của ${cleanName}. Duy trì Bot bơm kèo tự động chỉ ${Number(monthlyPriceVnd).toLocaleString("vi-VN")}đ/tháng.`,
  ];

  return {
    ok: formattedDeals.length > 0,
    kocName: cleanName,
    kocAffiliateId: cleanAffId,
    trialHours,
    monthlyPriceVnd: Number(monthlyPriceVnd),
    dealCount: formattedDeals.length,
    rejectedCount: rejectedUrls.length,
    deals: formattedDeals,
    telegramDigestText: lines.join("\n"),
  };
}

/**
 * Bộ lọc an ninh & hiệu quả kinh tế `0-token` cho Daemon săn cơ hội:
 * chặn các sàn `daBo`, chặn lệnh dụ chạy mã lạ (`RCE`), chặn `honeypot`, tách `HUMAN_ONLY` và lọc ổ spam bot.
 */
export function evaluateBountyOpportunitySafety(
  listing,
  { minExpectedValueUsd = 10, maxCompetitorsForAuto = 10, minHumanEscalationUsd = 200 } = {}
) {
  const title = String(listing?.title || "");
  const desc = String(listing?.description || "");
  const url = String(listing?.url || "");
  const fullText = `${title}\n${desc}\n${url}`;

  let hostname = "";
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    hostname = "";
  }

  if (DABO_BOUNTY_DOMAINS.some((dom) => hostname === dom || hostname.endsWith(`.${dom}`))) {
    return { action: "REJECT_DABO_PLATFORM", safeForBot: false, expectedValueUsd: 0, reason: `Nền tảng thuộc danh sách daBo (${hostname}).` };
  }

  if (RCE_RISK_PATTERNS.some((re) => re.test(fullText))) {
    return { action: "REJECT_RCE_RISK", safeForBot: false, expectedValueUsd: 0, reason: "Phát hiện dấu hiệu tải/chạy mã ngoài hoặc yêu cầu khóa ví nhạy cảm." };
  }

  if (HONEYPOT_PATTERNS.some((re) => re.test(fullText))) {
    return { action: "REJECT_HONEYPOT_OR_CAPTCHA", safeForBot: false, expectedValueUsd: 0, reason: "Phát hiện bẫy kiểm tra bot (honeypot) hoặc CAPTCHA." };
  }

  const payoutUsd = Math.max(0, Number(listing?.payoutUsd) || 0);
  const competitors = Math.max(0, Math.trunc(Number(listing?.competitorCount) || 0));
  const expectedValueUsd = Number((payoutUsd / (1 + competitors)).toFixed(2));
  const access = String(listing?.agentAccess || "UNKNOWN").trim().toUpperCase();

  if (access === "HUMAN_ONLY") {
    if (payoutUsd >= minHumanEscalationUsd && competitors <= 5) {
      return {
        action: "ESCALATE_HUMAN_REVIEW_HIGH_VALUE",
        safeForBot: false,
        expectedValueUsd,
        reason: "Gắn nhãn HUMAN_ONLY nhưng giải cao & ít cạnh tranh — chỉ chuẩn bị nháp trình CEO xem.",
      };
    }
    return { action: "SKIP_HUMAN_ONLY", safeForBot: false, expectedValueUsd, reason: "Bounty chỉ dành cho người nộp trực tiếp." };
  }

  if (competitors > maxCompetitorsForAuto) {
    return {
      action: "SKIP_SATURATED_SPAM",
      safeForBot: false,
      expectedValueUsd,
      reason: `Quá đông đối thủ (${competitors} > ${maxCompetitorsForAuto}), tỷ lệ trúng thấp.`,
    };
  }

  if (expectedValueUsd < minExpectedValueUsd) {
    return {
      action: "SKIP_LOW_EV",
      safeForBot: false,
      expectedValueUsd,
      reason: `Giá trị kỳ vọng (${expectedValueUsd} USD) thấp hơn ngưỡng ${minExpectedValueUsd} USD.`,
    };
  }

  return { action: "PURSUE_WITH_12M_DEMO", safeForBot: true, expectedValueUsd, reason: "Đạt chuẩn an toàn & giá trị kỳ vọng." };
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !window.__hd58BeaconInit) {
  window.__hd58BeaconInit = true;
  (function initHd58FunnelBeacon() {
    var TRACK_BASE = "https://radar-day-gia.radardaygia.workers.dev/api/track";
    var pageSlug = (window.location && window.location.pathname ? window.location.pathname.split("/").pop() : "") || "index.html";
    pageSlug = pageSlug.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 60) || "index.html";
    function ping(ev, id) {
      try {
        var url = TRACK_BASE + "?ev=" + encodeURIComponent(ev) + "&id=" + encodeURIComponent(String(id || pageSlug).slice(0, 60));
        if (navigator.sendBeacon) navigator.sendBeacon(url);
        else fetch(url, { mode: "cors", keepalive: true }).catch(function () {});
      } catch (_e) {}
    }
    ping("page_view", pageSlug);
    document.addEventListener("click", function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest("a,button") : null;
      if (!target) return;
      var href = target.getAttribute("href") || "";
      var tid = target.id || "";
      if (href.indexOf("gumroad.com") >= 0) {
        ping("gumroad_click", pageSlug);
      } else if (href.indexOf("toku.agency") >= 0) {
        ping("toku_click", pageSlug);
      } else if (/qr|unlock|pro|vietqr/i.test(tid) || /Mở Khóa|VietQR/i.test(target.textContent || "")) {
        ping("vietqr_intent", pageSlug);
      } else if (/audit-btn|pub-audit-btn/i.test(tid)) {
        ping("audit_run", pageSlug);
      } else if (/sample|mau/i.test(tid) || /Chạy Thử|Nạp Thử|Try Sample/i.test(target.textContent || "")) {
        ping("sample_run", pageSlug);
      }
    }, { passive: true });
  })();
}
