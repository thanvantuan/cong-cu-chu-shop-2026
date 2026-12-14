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
