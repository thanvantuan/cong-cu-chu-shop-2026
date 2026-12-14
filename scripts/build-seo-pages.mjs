#!/usr/bin/env node
/**
 * Generate 13 dedicated Vietnamese seller-tool & Shopee Mall price-check HTML pages + index directory + sitemap.xml + llms.txt + IndexNow key file.
 * Zero external dependencies, clean B2B light palette (#F8FAFC / #0F172A / #1D4ED8 / #059669 / #C1233C), zero purple.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = path.join(ROOT, "docs");
const SOI_GIA = path.join(DOCS, "soi-gia");
const BASE_URL = "https://thanvantuan.github.io/cong-cu-chu-shop-2026";
const WORKER_URL = "https://radar-day-gia.radardaygia.workers.dev";
const INDEXNOW_KEY = "a7f3e9c1b5d248e69012c4a8f6b3d9e1";

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function layout({ relRoot = ".", canonicalPath, title, description, ogImage, h1, subtitle, bodyHtml, faqItems = [], extraScript = "" }) {
  const faqSchema = faqItems.length
    ? `\n<script type="application/ld+json">${JSON.stringify({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faqItems.map((q) => ({
          "@type": "Question",
          name: q.q,
          acceptedAnswer: { "@type": "Answer", text: q.a },
        })),
      })}</script>`
    : "";

  const faqHtml = faqItems.length
    ? `<section class="card"><h2>Câu hỏi thường gặp</h2>${faqItems
        .map((q) => `<details open style="margin:8px 0"><summary><b>${esc(q.q)}</b></summary><p class="muted" style="margin:4px 0 0">${esc(q.a)}</p></details>`)
        .join("")}</section>`
    : "";

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${BASE_URL}/${canonicalPath}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${BASE_URL}/${canonicalPath}">
<meta property="og:image" content="${BASE_URL}/assets/${ogImage || "pin_d5_csvtool.png"}">
<style>
*{box-sizing:border-box}
body{margin:0;background:#F8FAFC;color:#0F172A;font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;overflow-x:hidden}
.wrap{max-width:960px;margin:0 auto;padding:18px 16px}
header{background:#FFFFFF;border-bottom:3px solid #1D4ED8;padding:16px 0}
nav.crumb{font-size:13px;color:#475569;margin-bottom:6px}
nav.crumb a{color:#1D4ED8;text-decoration:none;font-weight:600}
h1{margin:0;font-size:22px;color:#0F172A}
h2{font-size:18px;margin:0 0 10px;color:#0F172A}
.sub{color:#475569;font-size:14px;margin:6px 0 0}
.card{background:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px;padding:16px;margin:14px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
.btn{display:inline-block;padding:9px 14px;border:0;border-radius:8px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;color:#FFFFFF;background:#1D4ED8;margin:4px 4px 4px 0}
.btn.green{background:#059669}
.btn.red{background:#C1233C}
.btn.slate{background:#334155}
input,select,textarea{width:100%;font:inherit;padding:9px 10px;border:1px solid #CBD5E1;border-radius:8px;background:#FFFFFF;color:#0F172A;margin-top:4px}
textarea{min-height:80px;resize:vertical}
pre{background:#0F172A;color:#F8FAFC;padding:12px;border-radius:8px;overflow-x:auto;font-size:13px;line-height:1.5}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:8px 6px;border-bottom:1px solid #E2E8F0;text-align:left}
th{background:#F1F5F9;font-size:12px;text-transform:uppercase;color:#334155}
.tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:#DBEAFE;color:#1E40AF}
.tag.mall{background:#FEE2E2;color:#991B1B}
.muted{color:#475569;font-size:13px}
.status{padding:10px 12px;border-radius:8px;background:#F1F5F9;border:1px solid #CBD5E1;margin-top:10px;font-size:14px}
.status.ok{background:#ECFDF5;border-color:#10B981;color:#065F46}
.status.err{background:#FEF2F2;border-color:#EF4444;color:#991B1B}
footer{padding:14px 16px 28px;color:#64748B;font-size:12px;text-align:center}
</style>${faqSchema}
</head>
<body>
<header>
  <div class="wrap">
    <nav class="crumb"><a href="${relRoot}/index.html">Trang chủ Bộ Công Cụ Chủ Shop 2026</a> · <a href="${relRoot}/deal-shopee-mall-duoi-300k.html">Kèo Mall Dưới 300k</a></nav>
    <h1>${esc(h1)}</h1>
    <p class="sub">${esc(subtitle)}</p>
  </div>
</header>
<main class="wrap">
${bodyHtml}
${faqHtml}
</main>
<footer>
  Bộ Công Cụ Mã Nguồn Mở Chủ Shop 2026 · Minh bạch liên kết tiếp thị Shopee (giá mua không đổi) · <a href="${relRoot}/index.html" style="color:#475569">Về trang chính</a>
</footer>
${extraScript ? `<script>\n${extraScript}\n</script>` : ""}
</body>
</html>`;
}

function leadFormCard(defaultPkg = "free_trial_30m", placeholder = "VD: Mỗi sáng gộp 5 file CSV Shopee/KiotViet gửi Telegram lúc 8h...") {
  return `<section class="card">
  <h2>Đặt Viết Script / Tự Động Hóa Riêng Cho Shop (2 Suất Đầu 0đ · Sau 199k–499k)</h2>
  <p class="muted">Chỉ thanh toán sau khi chạy thử bản demo đúng ý bạn (có kỹ sư người thật kiểm tra mã trước khi giao).</p>
  <form id="d1-lead-form">
    <div class="grid">
      <label class="muted">Tên / Shop<input id="l-name" type="text" required maxlength="60" placeholder="VD: Chị Lan - Shop Mỹ Phẩm"></label>
      <label class="muted">Zalo hoặc Email nhận demo<input id="l-contact" type="text" required maxlength="80" placeholder="VD: Zalo 0912xxxxxx"></label>
      <label class="muted">Gói dịch vụ<select id="l-pkg">
        <option value="free_trial_30m"${defaultPkg === "free_trial_30m" ? " selected" : ""}>Suất trải nghiệm 0đ (&lt; 30 phút code)</option>
        <option value="pkg_a_199k"${defaultPkg === "pkg_a_199k" ? " selected" : ""}>Gói A — 199.000đ (Script CSV/Excel)</option>
        <option value="pkg_b_299k"${defaultPkg === "pkg_b_299k" ? " selected" : ""}>Gói B — 299.000đ (Google Sheets + Telegram)</option>
        <option value="pkg_c_499k"${defaultPkg === "pkg_c_499k" ? " selected" : ""}>Gói C — 499.000đ (Bot Telegram 24/7)</option>
      </select></label>
    </div>
    <label class="muted" style="display:block;margin-top:8px">Mô tả việc lặp lại muốn tự động hóa<textarea id="l-task" required maxlength="600" placeholder="${esc(placeholder)}"></textarea></label>
    <p><button type="submit" class="btn green" id="l-btn">Gửi Yêu Cầu Demo Trực Tiếp</button> <a class="btn" href="./index.html">Mở Công Cụ Offline</a></p>
    <div id="l-out" class="status" hidden aria-live="polite"></div>
  </form>
</section>`;
}

const LEAD_FORM_JS = `(function(){
  var f=document.getElementById("d1-lead-form");if(!f)return;
  f.addEventListener("submit",function(e){
    e.preventDefault();
    var btn=document.getElementById("l-btn"),out=document.getElementById("l-out");
    btn.disabled=true;out.hidden=false;out.className="status";out.textContent="Đang gửi yêu cầu...";
    fetch("${WORKER_URL}/api/leads",{
      method:"POST",
      body:JSON.stringify({
        name:document.getElementById("l-name").value.trim(),
        contact:document.getElementById("l-contact").value.trim(),
        pkg:document.getElementById("l-pkg").value,
        task:"["+document.title.slice(0,40)+"] "+document.getElementById("l-task").value.trim()
      })
    }).then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
    .then(function(res){
      if(!res.ok||!res.d||!res.d.ok)throw new Error((res.d&&res.d.error)||"Lỗi gửi form");
      out.className="status ok";out.textContent="Đã nhận yêu cầu #"+res.d.leadId+"! Tâm sẽ phản hồi qua Zalo/Email bạn vừa nhập.";
      f.reset();
    }).catch(function(err){
      out.className="status err";out.textContent="Lỗi: "+(err&&err.message||"Vui lòng thử lại.");
    }).finally(function(){btn.disabled=false;});
  });
})();`;

const PRODUCTS = [
  {
    slug: "cosrx-low-ph-150ml.html",
    name: "Sữa rửa mặt Cosrx Low pH Good Morning Gel Cleanser 150ml",
    category: "Chăm sóc da · Shopee Mall",
    price: "~61.000đ",
    origPrice: "130.000đ",
    off: "-53%",
    shortUrl: "https://s.shopee.vn/70MOQNDmu9",
    img: "pin_d5_cosrx.png",
    pros: "Độ pH dịu nhẹ 5.0–6.0, chứa BHA tự nhiên & tinh dầu tràm trà hỗ trợ làm sạch dầu thừa buổi sáng mà ít gây căng rít.",
    caveat: "Mùi tràm trà đặc trưng có thể hơi nồng với người nhạy cảm mùi; da quá khô nên dưỡng ẩm ngay sau khi rửa.",
    checklist: "Kiểm tra đúng gian hàng Dear Skin Mall / Cosrx Official Store và bấm áp mã Freeship / voucher sàn trước khi thanh toán.",
  },
  {
    slug: "cap-sac-ugreen-pd-100w.html",
    name: "Cáp sạc nhanh Type-C sang Type-C Ugreen US316/US334 PD 100W",
    category: "Phụ kiện công nghệ · Ugreen Flagship",
    price: "~149.000đ",
    origPrice: "208.000đ",
    off: "-28%",
    shortUrl: "https://s.shopee.vn/7KzHcca2Nf",
    img: "pin_d5_ugreen.png",
    pros: "Hỗ trợ công suất tối đa 100W (5A), dùng chung được cho laptop USB-C, tablet, điện thoại và truyền dữ liệu 480Mbps.",
    caveat: "Băng thông truyền dữ liệu chuẩn USB 2.0 (480Mbps), không thay thế cáp xuất màn hình 4K hay Thunderbolt tốc độ cao.",
    checklist: "Chọn đúng phân loại chiều dài (1m / 2m) và mã đầu cáp trong UGREEN Flagship Store vì giá giữa các độ dài chênh nhau.",
  },
  {
    slug: "binh-giu-nhiet-locknlock-550ml.html",
    name: "Bình giữ nhiệt Lock&Lock Energetic One-Touch 550ml LHC3249",
    category: "Gia dụng văn phòng · Lock&Lock Official",
    price: "~259.000đ",
    origPrice: "528.000đ",
    off: "-51%",
    shortUrl: "https://s.shopee.vn/8fUfD3sX5g",
    img: "pin_d5_lock.png",
    pros: "Nắp bật một chạm tiện mở khi đang làm việc hoặc lái xe, dung tích 550ml gọn bàn làm việc, inox 304 chính hãng.",
    caveat: "Không bỏ trực tiếp vào máy rửa bát nhiệt độ cao hoặc ngăn đá vì có thể làm hỏng gioăng giữ nhiệt.",
    checklist: "So sánh trực tiếp màu sắc trong Lock&Lock Official Store (một số màu sale sâu theo từng khung giờ).",
  },
  {
    slug: "cu-sac-nhanh-anker-313-30w.html",
    name: "Củ sạc nhanh Anker 313 Gen 2 30W USB-C PIQ 3.0 A2639",
    category: "Phụ kiện sạc · Anker Official",
    price: "~299.000đ",
    origPrice: "500.000đ",
    off: "-40%",
    shortUrl: "https://s.shopee.vn/1W1UfuIRuw",
    img: "pin_d5_ugreen.png",
    pros: "Chuẩn PD/PPS hỗ trợ sạc nhanh ổn định cho iPhone/Android (tới 27W–30W), chân cắm gọn và bảo vệ quá nhiệt.",
    caveat: "Chỉ có 1 cổng USB-C và chưa kèm sẵn dây cáp (cần dùng thêm cáp C-to-C hoặc C-to-Lightning rời).",
    checklist: "Đối chiếu mã A2639 trong ANKER OFFICIAL STORE và áp thêm mã giảm giá phụ kiện 10–15% nếu còn lượt.",
  },
  {
    slug: "kem-chong-nang-la-roche-posay-50ml.html",
    name: "Kem chống nắng La Roche-Posay Anthelios UVMune 400 XL 50ml",
    category: "Chăm sóc da · Shopee Mall",
    price: "~488.000đ",
    origPrice: "560.000đ",
    off: "-13%",
    shortUrl: "https://s.shopee.vn/7AfocgD9ZA",
    img: "pin_d5_cosrx.png",
    pros: "Màng lọc chống tia UVA/UVB phổ rộng cao, kết cấu thoáng nhẹ phù hợp da dầu hỗn hợp khí hậu nóng ẩm.",
    caveat: "Giá niêm yết cao ở phân khúc dược mỹ phẩm, nên canh combo tặng kèm mini-size trên Mall để tối ưu chi phí/ml.",
    checklist: "Kiểm tra quà tặng kèm trong giỏ hàng và tem phụ nhập khẩu chính hãng trước khi bấm đặt.",
  },
  {
    slug: "sac-du-phong-baseus-qi2-15w.html",
    name: "Sạc dự phòng không dây Baseus Qi2 15W 10000mAh chính hãng",
    category: "Phụ kiện · Baseus Mall",
    price: "~689.000đ",
    origPrice: "990.000đ",
    off: "-30%",
    shortUrl: "https://s.shopee.vn/3LT63dRkLP",
    img: "pin_d5_ugreen.png",
    pros: "Chuẩn sạc từ tính Qi2 15W hít lưng gọn không vướng dây, dung lượng 10.000mAh đủ mang lên máy bay và nạp 1–2 lần đầy pin.",
    caveat: "Sạc không dây từ tính sinh nhiệt nhẹ hơn sạc dây; cần ốp lưng có vòng từ tính (MagSafe) để hít chắc.",
    checklist: "Kiểm tra phân loại dung lượng và bảo hành chính hãng trên gian hàng Mall.",
  },
  {
    slug: "noi-chien-khong-dau-hafele-hs-af601b.html",
    name: "Nồi chiên không dầu Hafele HS-AF601B chính hãng Mall",
    category: "Gia dụng bếp · Hafele Mall",
    price: "~1.250.000đ",
    origPrice: "2.490.000đ",
    off: "-50%",
    shortUrl: "https://s.shopee.vn/3VmWFwR70Q",
    img: "pin_d5_lock.png",
    pros: "Thiết kế chắc chắn chuẩn thương hiệu bếp châu Âu, chiên nướng đều nhiệt và dễ vệ sinh rổ chiên sau bữa ăn.",
    caveat: "Kích thước khá đầm, cần đo trước chiều rộng mặt bếp để đặt thoáng khe tản nhiệt phía sau.",
    checklist: "Kiểm tra phí vận chuyển hàng cồng kềnh và áp mã Freeship Xtra / voucher ngành hàng Điện gia dụng.",
  },
  {
    slug: "noi-com-dien-tu-cuckoo-cr-0675f.html",
    name: "Nồi cơm điện tử CUCKOO CR-0675F 1.08L bản quốc tế chính hãng",
    category: "Gia dụng bếp · Cuckoo Flagship",
    price: "~1.560.000đ",
    origPrice: "2.185.000đ",
    off: "-29%",
    shortUrl: "https://s.shopee.vn/6q2yE4EQF8",
    img: "pin_d5_lock.png",
    pros: "Dung tích 1,08L vừa vặn cho 2–4 người ăn, lòng nồi phủ chống dính dày và nhiều chế độ nấu cơm/cháo ổn định.",
    caveat: "Không phải dòng cao tần áp suất (IH), thời gian nấu tiêu chuẩn tầm 35–45 phút tùy loại gạo.",
    checklist: "Xác nhận đúng bản quốc tế có bảo hành chính hãng tại CUCKOO Flagship Store.",
  },
];

const ALL_URLS = [
  `${BASE_URL}/index.html`,
  `${BASE_URL}/gop-hoa-don-dien-tu-xml-sang-excel.html`,
  `${BASE_URL}/gop-file-csv-don-hang-shopee-tiktok.html`,
  `${BASE_URL}/tinh-phi-san-shopee-2026.html`,
  `${BASE_URL}/google-apps-script-bao-cao-telegram.html`,
  `${BASE_URL}/lam-sach-link-shopee.html`,
  `${BASE_URL}/deal-shopee-mall-duoi-300k.html`,
  `${BASE_URL}/kiem-tra-seo-ai-website.html`,
  `${BASE_URL}/demos/kiotviet-ai-hub.html`,
  `${BASE_URL}/demos/camera-ai-dashboard.html`,
  ...PRODUCTS.map((p) => `${BASE_URL}/soi-gia/${p.slug}`),
];

function isHandcraftedRichHtml(filePath) {
  if (!filePath.endsWith(".html") || !fs.existsSync(filePath)) return false;
  try {
    return fs.readFileSync(filePath, "utf8").includes("vn-einvoice-kit.js");
  } catch {
    return false;
  }
}

function writeFileEnsure(filePath, content) {
  if (isHandcraftedRichHtml(filePath)) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function buildToolPages() {
  // 1. gop-file-csv-don-hang-shopee-tiktok.html
  writeFileEnsure(
    path.join(DOCS, "gop-file-csv-don-hang-shopee-tiktok.html"),
    layout({
      canonicalPath: "gop-file-csv-don-hang-shopee-tiktok.html",
      title: "Gộp & Khử Trùng Nhiều File CSV Đơn Hàng Shopee, TikTok Shop Miễn Phí (100% Offline)",
      description: "Hướng dẫn và công cụ gộp nhiều file CSV đơn hàng Shopee, TikTok Shop tự động lọc đơn hủy, khử trùng mã đơn ngay trên trình duyệt hoặc Python không gửi dữ liệu ra ngoài.",
      h1: "Gộp & Khử Trùng Nhiều File CSV Đơn Shopee / TikTok Shop (100% Offline)",
      subtitle: "Xử lý trực tiếp trên máy bạn (0đ), không cần tải dữ liệu đơn hàng nhạy cảm của shop lên bất kỳ máy chủ nào.",
      bodyHtml: `<section class="card">
  <h2>Cách 1: Dùng Ngay Công Cụ Gộp CSV Trên Trình Duyệt (Mất 5 Giây)</h2>
  <p>Bấm mở trang chính để chọn nhiều file <code>.csv</code> cùng lúc (hỗ trợ cả dấu phẩy <code>,</code> và chấm phẩy <code>;</code>, tự đọc BOM UTF-8 tiếng Việt của Shopee/TikTok Shop):</p>
  <p><a class="btn green" href="./index.html#csv-tool">Mở Trình Gộp CSV Offline Ngay (0đ)</a> <a class="btn slate" href="https://github.com/thanvantuan/cong-cu-chu-shop-2026/blob/main/scripts/gop-don-excel-csv-shopee.py" target="_blank" rel="noopener">Xem File Python Đầy Đủ</a></p>
</section>
<section class="card">
  <h2>Cách 2: Chạy Script Python Tự Động Trên Máy Tính (Khi Có Hàng Chục File)</h2>
  <pre>import csv, glob

seen, total = set(), 0.0
for path in glob.glob("*.csv"):
    with open(path, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            oid = (row.get("Mã đơn hàng") or row.get("Order ID") or "").strip()
            status = (row.get("Trạng thái Đơn hàng") or row.get("Order Status") or "").lower()
            if not oid or oid in seen or "hủy" in status or "cancel" in status:
                continue
            seen.add(oid)
            amt = row.get("Tổng số tiền người mua thanh toán") or row.get("Total Amount") or "0"
            total += float(amt.replace(",", "").strip() or 0)
print(f"Don hop le: {len(seen)} | Doanh thu: {total:,.0f} VND")</pre>
</section>
${leadFormCard("pkg_a_199k", "VD: Shop có 6 file Excel KiotViet + Shopee + TikTok mỗi tuần, muốn gộp giữ nguyên cột SKU và phí vận chuyển...")}`,
      faqItems: [
        { q: "Dữ liệu đơn hàng và SĐT khách có bị tải lên mạng không?", a: "Không. Trình gộp CSV chạy hoàn toàn bằng JavaScript ngay trong trình duyệt của bạn hoặc bằng Python trên máy cá nhân." },
        { q: "Công cụ có lọc trùng mã đơn khi xuất nhiều file giao ngày nhau không?", a: "Có. Hệ thống dùng Mã đơn hàng (Order ID) làm khóa duy nhất để giữ 1 bản ghi và loại bỏ dòng Đã hủy/Cancelled." },
      ],
      extraScript: LEAD_FORM_JS,
    })
  );

  // 2. tinh-phi-san-shopee-2026.html
  writeFileEnsure(
    path.join(DOCS, "tinh-phi-san-shopee-2026.html"),
    layout({
      canonicalPath: "tinh-phi-san-shopee-2026.html",
      title: "Máy Tính Phí Sàn Shopee 2026 & Giá Hòa Vốn Chủ Shop (Cập Nhật Đủ Phí + Thuế)",
      description: "Tính nhanh lãi ròng thực nhận mỗi đơn Shopee 2026 sau phí cố định, phí thanh toán, phí Freeship/Voucher Xtra, phí hạ tầng, thuế 1,5% và chi phí hoàn hàng.",
      h1: "Máy Tính Phí Sàn Shopee 2026 & Giá Hòa Vốn Chủ Shop",
      subtitle: "Nhập nhanh giá bán, giá vốn nhập hàng và các loại % phí sàn đang áp dụng cho shop để kiểm tra lãi thật trên từng đơn.",
      bodyHtml: `<section class="card">
  <h2>Tính Nhanh Lãi Ròng / Đơn (Chạy Tức Thì Trong Trình Duyệt)</h2>
  <form id="calc-local">
    <div class="grid">
      <label class="muted">Giá bán thu khách (đ)<input id="c-sell" type="number" value="199000" min="1000"></label>
      <label class="muted">Giá vốn + ship về kho (đ)<input id="c-cost" type="number" value="76000" min="0"></label>
      <label class="muted">Đóng gói + phí hạ tầng/đơn (đ)<input id="c-pack" type="number" value="6000" min="0"></label>
      <label class="muted">Tổng % phí sàn (cố định + thanh toán + dịch vụ)<input id="c-fee" type="number" value="20.91" step="0.1" min="0"></label>
      <label class="muted">Thuế khấu trừ (%)<input id="c-tax" type="number" value="1.5" step="0.1" min="0"></label>
      <label class="muted">Quảng cáo + dự phòng hoàn (%)<input id="c-ads" type="number" value="5" step="0.5" min="0"></label>
    </div>
    <p><button type="submit" class="btn green">Tính Lãi Ròng Ngay</button> <a class="btn" href="${WORKER_URL}/#tab-calc" target="_blank" rel="noopener">Mở Bản Tính Cước 1688 Đầy Đủ</a></p>
  </form>
  <div id="calc-res" class="status ok">Bấm <b>Tính Lãi Ròng Ngay</b> hoặc chỉnh số ở trên để xem kết quả.</div>
</section>
${leadFormCard("pkg_b_299k", "VD: Cần file Google Sheets tự cập nhật lãi ròng từng mã SKU Shopee + TikTok mỗi ngày...")}`,
      faqItems: [
        { q: "Tại sao doanh thu trên Kênh Người Bán cao nhưng tiền về ví ít hơn hẳn?", a: "Vì tiền về ví đã trừ Phí cố định, Phí thanh toán (~4,91%), Phí dịch vụ (Freeship/Voucher Xtra nếu đăng ký), phí hạ tầng trên mỗi đơn, thuế khấu trừ và hoàn hàng." },
        { q: "Biên lợi nhuận ròng tối thiểu nên giữ ở mức nào?", a: "Đa số shop bán lẻ giữ tối thiểu 12–18% sau toàn bộ phí để chịu được chi phí quảng cáo và tỉ lệ bom/hoàn hàng." },
      ],
      extraScript: `document.getElementById("calc-local").addEventListener("submit", function(e){
  e.preventDefault();
  var sell=+document.getElementById("c-sell").value||0;
  var cost=+document.getElementById("c-cost").value||0;
  var pack=+document.getElementById("c-pack").value||0;
  var feePct=+document.getElementById("c-fee").value||0;
  var taxPct=+document.getElementById("c-tax").value||0;
  var adsPct=+document.getElementById("c-ads").value||0;
  var pctSum=(feePct+taxPct+adsPct)/100;
  var totalDeduct=cost+pack+sell*pctSum;
  var net=sell-totalDeduct;
  var margin=sell>0?(net/sell*100).toFixed(1):0;
  var breakEven=pctSum<1?Math.ceil((cost+pack)/(1-pctSum)):0;
  var res=document.getElementById("calc-res");
  res.className="status "+(net>=0?"ok":"err");
  res.innerHTML="<b>Lãi ròng/đơn: "+Math.round(net).toLocaleString("vi-VN")+"đ ("+margin+"%)</b> · Tổng khấu trừ sàn & chi phí: "+Math.round(totalDeduct).toLocaleString("vi-VN")+"đ · Giá bán hòa vốn tối thiểu: <b>"+breakEven.toLocaleString("vi-VN")+"đ</b>";
});
${LEAD_FORM_JS}`,
    })
  );

  // 3. google-apps-script-bao-cao-telegram.html
  writeFileEnsure(
    path.join(DOCS, "google-apps-script-bao-cao-telegram.html"),
    layout({
      canonicalPath: "google-apps-script-bao-cao-telegram.html",
      title: "Code Google Apps Script Tự Động Gửi Báo Cáo Doanh Thu Google Sheets Về Telegram Mỗi Sáng",
      description: "Sao chép ngay đoạn code Google Apps Script miễn phí giúp tổng hợp đơn hợp lệ, lọc đơn hủy trong Google Sheets và bắn báo cáo về Telegram lúc 08:00 sáng.",
      h1: "Code Google Apps Script Gửi Báo Cáo Doanh Thu Google Sheets Về Telegram",
      subtitle: "Chạy hoàn toàn miễn phí trên hạ tầng Google Workspace (không cần thuê server hay VPS riêng).",
      bodyHtml: `<section class="card">
  <h2>4 Bước Cài Đặt Trong 3 Phút</h2>
  <ol>
    <li>Mở file Google Sheets quản lý đơn hàng (Cột A: Mã đơn, Cột B: Trạng thái, Cột C: Giá trị đơn).</li>
    <li>Vào <b>Tiện ích mở rộng (Extensions) &rarr; Apps Script</b>, dán đoạn code dưới đây và điền <code>BOT_TOKEN</code> + <code>CHAT_ID</code>.</li>
    <li>Lưu dự án và chạy thử 1 lần để cấp quyền đọc Sheet.</li>
    <li>Vào mục <b>Triggers (Đồng hồ)</b> bên trái &rarr; <b>Add Trigger</b> &rarr; Chọn hàm <code>guiBaoCaoDoanhThuTelegram</code> chạy theo ngày lúc <code>8am to 9am</code>.</li>
  </ol>
  <pre>function guiBaoCaoDoanhThuTelegram() {
  var BOT_TOKEN = "DIEN_BOT_TOKEN_CUA_BAN";
  var CHAT_ID = "DIEN_CHAT_ID_CUA_BAN";
  var rows = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet().getDataRange().getValues();
  if (rows.length &lt; 2) return;
  var seen = {}, valid = 0, cancelled = 0, rev = 0;
  for (var i = 1; i &lt; rows.length; i++) {
    var oid = String(rows[i][0] || "").trim();
    var st = String(rows[i][1] || "").toLowerCase();
    var amt = Number(String(rows[i][2] || "0").replace(/[^\d.-]/g, "")) || 0;
    if (!oid || seen[oid]) continue;
    seen[oid] = true;
    if (st.indexOf("hủy") !== -1 || st.indexOf("cancel") !== -1) { cancelled++; continue; }
    valid++; rev += amt;
  }
  var msg = "BAO CAO SANG\\n- Don hop le: " + valid + "\\n- Don huy: " + cancelled + "\\n- Doanh thu: " + Math.round(rev).toLocaleString("vi-VN") + " VND";
  UrlFetchApp.fetch("https://api.telegram.org/bot" + BOT_TOKEN + "/sendMessage", {
    method: "post", payload: { chat_id: CHAT_ID, text: msg }
  });
}</pre>
  <p><a class="btn slate" href="https://github.com/thanvantuan/cong-cu-chu-shop-2026/blob/main/scripts/bao-cao-google-sheets-telegram.gs" target="_blank" rel="noopener">Mở File .gs Trên GitHub</a></p>
</section>
${leadFormCard("pkg_b_299k", "VD: Google Sheets của shop có nhiều tab theo tháng và muốn báo cáo tách riêng từng kênh Shopee/TikTok/Facebook về nhóm Telegram...")}`,
      faqItems: [
        { q: "Google Apps Script có bị giới hạn số lần gửi miễn phí mỗi ngày không?", a: "Tài khoản Gmail thường gọi UrlFetchApp miễn phí lên tới 20.000 lượt/ngày — thừa dùng cho báo cáo hàng ngày của shop." },
        { q: "Làm sao lấy CHAT_ID của nhóm Telegram công ty?", a: "Thêm bot của bạn vào nhóm Telegram, gửi 1 tin nhắn bất kỳ rồi truy cập https://api.telegram.org/bot<TOKEN>/getUpdates để lấy số chat.id." },
      ],
      extraScript: LEAD_FORM_JS,
    })
  );

  // 4. lam-sach-link-shopee.html
  writeFileEnsure(
    path.join(DOCS, "lam-sach-link-shopee.html"),
    layout({
      canonicalPath: "lam-sach-link-shopee.html",
      title: "Công Cụ Làm Sạch Link Shopee Bỏ Tham Số Tracking & Tách Shop ID / Item ID",
      description: "Dán link sản phẩm Shopee dài ngoằng có gads_t_sig/sp_atk để rút gọn về đường dẫn chuẩn https://shopee.vn/product/SHOPID/ITEMID ngay trên trình duyệt.",
      h1: "Công Cụ Làm Sạch Link Shopee & Bóc Shop ID / Item ID",
      subtitle: "Loại bỏ các tham số theo dõi dài dòng khi gửi link sản phẩm cho khách hoặc lưu vào bảng quản lý hàng hóa.",
      bodyHtml: `<section class="card">
  <h2>Dán Link Sản Phẩm Shopee Cần Làm Sạch</h2>
  <form id="clean-form">
    <input id="clean-in" type="url" required placeholder="VD: https://shopee.vn/Ten-San-Pham-i.285362501.3368109610?sp_atk=abc...">
    <p><button type="submit" class="btn green">Làm Sạch Link Ngay</button> <a class="btn" href="${WORKER_URL}/#tab-clean" target="_blank" rel="noopener">Bản Server API Làm Sạch Link</a></p>
  </form>
  <div id="clean-out" class="status">Dán đường dẫn có dạng <code>-i.SHOPID.ITEMID</code> hoặc <code>/product/SHOPID/ITEMID</code> rồi bấm nút.</div>
</section>
${leadFormCard("free_trial_30m", "VD: Cần script tự chuẩn hóa hàng trăm link Shopee trong Google Sheets ra mã sản phẩm sạch...")}`,
      faqItems: [
        { q: "Link sạch https://shopee.vn/product/SHOPID/ITEMID có mở được trên cả web và app không?", a: "Có. Đây là định dạng chuẩn ngắn nhất của Shopee theo cặp ID cửa hàng và mã sản phẩm, không chứa chuỗi tracking thừa." },
      ],
      extraScript: `document.getElementById("clean-form").addEventListener("submit",function(e){
  e.preventDefault();
  var raw=document.getElementById("clean-in").value.trim();
  var out=document.getElementById("clean-out");
  var m=raw.match(/-i\\.(\\d{3,15})\\.(\\d{3,15})/)||raw.match(/\\/product\\/(\\d{3,15})\\/(\\d{3,15})/);
  if(!m){out.className="status err";out.textContent="Không tìm thấy cặp ShopID.ItemID hợp lệ trong đường dẫn.";return;}
  var clean="https://shopee.vn/product/"+m[1]+"/"+m[2];
  out.className="status ok";
  out.innerHTML="<b>Link sạch:</b> <code>"+clean+"</code> · Shop ID: <b>"+m[1]+"</b> · Item ID: <b>"+m[2]+"</b>";
});
${LEAD_FORM_JS}`,
    })
  );

  // 5. deal-shopee-mall-duoi-300k.html
  const sub300 = PRODUCTS.slice(0, 4);
  writeFileEnsure(
    path.join(DOCS, "deal-shopee-mall-duoi-300k.html"),
    layout({
      canonicalPath: "deal-shopee-mall-duoi-300k.html",
      title: "Top Kèo Shopee Mall Dưới 300k Đúng Giá Thật Cho Bàn Làm Việc & Cá Nhân (2026)",
      description: "Tổng hợp 4 sản phẩm Shopee Mall nhu cầu hàng ngày giá mềm dưới 300.000đ (Cosrx 61k, Cáp Ugreen 100W 149k, Bình Lock&Lock 259k, Sạc Anker 30W 299k) kèm lưu ý trước khi mua.",
      h1: "Top 4 Kèo Shopee Mall Dưới 300k Đáng Tiền Nhất Cho Cá Nhân & Dân Văn Phòng",
      subtitle: "Minh bạch liên kết tiếp thị liên kết: giá mua giữ nguyên, luôn kèm nhược điểm thực tế để bạn đối chiếu trước khi chốt.",
      bodyHtml: `<section class="card">
  <h2>Bảng Đối Chiếu Nhanh 4 Sản Phẩm Mall Dưới 300.000đ</h2>
  <table>
    <thead><tr><th>Sản phẩm chính hãng Mall</th><th>Giá tham khảo</th><th>Bài soi giá chi tiết</th><th>Mở Shopee</th></tr></thead>
    <tbody>
      ${sub300
        .map(
          (p) => `<tr>
        <td><b>${esc(p.name)}</b><br><span class="muted">${esc(p.category)}</span></td>
        <td><b>${esc(p.price)}</b> <span class="tag mall">${esc(p.off)}</span></td>
        <td><a href="./soi-gia/${p.slug}">Đọc ưu/nhược điểm</a></td>
        <td><a class="btn red" href="${p.shortUrl}" target="_blank" rel="nofollow sponsored noopener">Mở Shopee</a></td>
      </tr>`
        )
        .join("")}
    </tbody>
  </table>
</section>
<section class="card">
  <h2>Xem Thêm Các Kèo Gia Dụng & Chăm Sóc Da Từ 488k–1.560k</h2>
  <div class="grid">
    ${PRODUCTS.slice(4)
      .map(
        (p) => `<div style="border:1px solid #E2E8F0;border-radius:8px;padding:12px">
      <span class="tag mall">${esc(p.off)}</span> <b>${esc(p.price)}</b><br>
      <a href="./soi-gia/${p.slug}" style="color:#0F172A;font-weight:700;text-decoration:none">${esc(p.name)}</a>
    </div>`
      )
      .join("")}
  </div>
</section>`,
      faqItems: [
        { q: "Giá hiển thị trên trang có đảm bảo cố định cả tháng không?", a: "Giá Shopee thay đổi theo khung giờ Flash Sale và mã giảm giá của từng tài khoản, hãy bấm nút Mở Shopee để kiểm tra giá chốt cuối trong giỏ hàng." },
      ],
    })
  );

  // 6. kiem-tra-seo-ai-website.html (Phuong an 2: Micro-SaaS 99k/299k VietQR T+0)
  writeFileEnsure(
    path.join(DOCS, "kiem-tra-seo-ai-website.html"),
    layout({
      canonicalPath: "kiem-tra-seo-ai-website.html",
      title: "Kiểm Tra SEO Kỹ Thuật & Khả Năng Hiển Thị AI Search (Google / ChatGPT / Perplexity) — Miễn Phí",
      description: "Quét nhanh 10 tiêu chí SEO & AI Search cho website công khai (HTTPS, Title, Meta, H1, Schema JSON-LD, robots.txt, sitemap.xml, llms.txt) và tạo bộ tệp vá chuẩn chỉ từ 99k.",
      h1: "Khám SEO Kỹ Thuật & Độ Sẵn Sàng Cho AI Search (3 Giây · 0đ)",
      subtitle: "Kiểm tra trực tiếp website của bạn có đang bị Google, ChatGPT Search hay Perplexity bỏ sót vì thiếu llms.txt, Schema JSON-LD hay lỗi robots.txt không.",
      bodyHtml: `<section class="card">
  <h2>1. Nhập Tên Miền Website Cần Kiểm Tra (Miễn Phí)</h2>
  <form id="pub-audit-form">
    <div class="grid">
      <input id="pub-audit-url" type="text" required placeholder="VD: tenmiencuaban.vn" aria-label="Tên miền website">
      <div><button type="submit" class="btn green" id="pub-audit-btn">Chạy Kiểm Tra 10 Tiêu Chí</button></div>
    </div>
  </form>
  <div id="pub-audit-out" class="status" style="margin-top:12px">Nhập tên miền công khai (VD: <code>example.com</code>) rồi bấm nút để chấm điểm /100 và xem trước file vá mẫu.</div>
</section>`,
      faqItems: [
        { q: "Tệp /llms.txt dùng để làm gì trong SEO 2026?", a: "llms.txt là chuẩn mục lục Markdown giúp ChatGPT Search, Perplexity và Claude đọc chính xác trang chủ, dịch vụ và giá của doanh nghiệp mà không bị lẫn rác giao diện." },
        { q: "Gói bộ tệp vá 99.000đ gồm những gì?", a: "Gồm 4 tệp cấu hình tạo riêng theo đúng tên miền và ngành nghề của bạn (robots.txt mở khóa AI bot, llms.txt chuẩn GEO, sitemap.xml và Schema.org JSON-LD) kèm hướng dẫn dán trong 5 phút." },
      ],
      extraScript: `(function(){
  var af=document.getElementById("pub-audit-form");if(!af)return;
  af.addEventListener("submit",function(e){
    e.preventDefault();
    var out=document.getElementById("pub-audit-out"),btn=document.getElementById("pub-audit-btn");
    var urlVal=document.getElementById("pub-audit-url").value.trim();
    btn.disabled=true;out.className="status";out.textContent="Đang kiểm tra 10 tiêu chí của "+urlVal+"...";
    fetch("${WORKER_URL}/api/site-audit?url="+encodeURIComponent(urlVal)).then(function(r){return r.json();}).then(function(d){
      if(!d.ok){out.className="status err";out.textContent=d.error||"Không kiểm tra được tên miền này.";return;}
      var list=d.checks.map(function(c){return "<div>"+(c.pass?"✅ ":"❌ ")+"<b>"+c.label.replace(/</g,"&lt;")+"</b>: <span class='muted'>"+c.detail.replace(/</g,"&lt;")+"</span></div>";}).join("");
      var slug=d.hostname.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6)||"WEB";
      var memo=("HD58SEO"+slug).slice(0,15);
      var qr="${WORKER_URL}/api/sepay-qr.png?amount=99000&orderCode="+encodeURIComponent(memo);
      out.className="status ok";
      out.innerHTML="<div style='font-size:20px;font-weight:800'>Điểm SEO & AI Search: "+d.score+"/100 (Hạng "+d.grade+")</div>"+
        "<p class='muted'>Đạt "+d.passedCount+"/10 · Thiếu "+d.failedCount+" hạng mục quan trọng.</p>"+
        "<div style='display:grid;gap:6px;margin:10px 0'>"+list+"</div>"+
        "<p><b>Đặt Bộ 4 Tệp Vá Riêng Cho "+d.hostname+" (99.000đ · VietQR VPBank tự động T+0 · Mã đơn <code>"+memo+"</code>):</b></p>"+
        "<img src='"+qr+"' alt='VietQR 99k' style='max-width:240px;border:1px solid #CBD5E1;border-radius:8px;display:block;margin:8px 0'>"+
        "<p><a class='btn green' href='${WORKER_URL}/#tab-audit' target='_blank' rel='noopener'>Gửi Zalo/Email Nhận Bộ Tệp 99k Hoặc Thuê Cài 299k</a></p>";
    }).catch(function(){out.className="status err";out.textContent="Lỗi mạng, vui lòng thử lại.";}).finally(function(){btn.disabled=false;});
  });
})();`,
    })
  );
}

function buildProductPages() {
  for (const p of PRODUCTS) {
    writeFileEnsure(
      path.join(SOI_GIA, p.slug),
      layout({
        relRoot: "..",
        canonicalPath: `soi-gia/${p.slug}`,
        ogImage: p.img,
        title: `Soi Giá Thật & Đánh Giá ${p.name} (${p.price}) — Shopee Mall`,
        description: `Kiểm tra ưu điểm, điểm trừ cần lưu ý và link chính hãng ${p.name} trên Shopee Mall (tham khảo ${p.price}, niêm yết ${p.origPrice}).`,
        h1: `Soi Giá & Đánh Giá: ${p.name}`,
        subtitle: `${p.category} · Giá tham khảo ${p.price} (niêm yết ${p.origPrice}, giảm ${p.off}).`,
        bodyHtml: `<section class="card">
  <span class="tag mall">Shopee Mall Chính Hãng</span> <span class="tag">${esc(p.off)} · ${esc(p.price)}</span>
  <h2 style="margin-top:10px">Điểm Mạnh Đáng Mua</h2>
  <p>${esc(p.pros)}</p>
  <h2>Điểm Cần Lưu Ý Trước Khi Đặt</h2>
  <p>${esc(p.caveat)}</p>
  <h2>Checklist Kiểm Tra Giá Đáy Trên App Shopee</h2>
  <p class="muted">${esc(p.checklist)}</p>
  <p style="margin-top:14px">
    <a class="btn red" href="${p.shortUrl}" target="_blank" rel="nofollow sponsored noopener">Kiểm Tra Giá Hiện Tại Trên Shopee Mall</a>
    <a class="btn slate" href="../deal-shopee-mall-duoi-300k.html">Xem Kèo Dưới 300k Khác</a>
  </p>
  <p class="muted">Minh bạch: Liên kết có gắn mã tiếp thị liên kết Shopee, giá bạn thanh toán không thay đổi.</p>
</section>`,
        faqItems: [
          { q: `${p.name} có phải hàng Shopee Mall không?`, a: "Liên kết trỏ thẳng về gian hàng chính hãng trên Shopee. Hãy kiểm tra lại nhãn Mall và phân loại hàng trước khi bấm Thanh toán." },
        ],
      })
    );
  }
}

function updateIndexAndFeeds() {
  const indexPath = path.join(DOCS, "index.html");
  let html = fs.readFileSync(indexPath, "utf8");
  const navBlock = `<!-- SEO_NAV_START -->
  <section class="card" id="thu-vien-huong-dan">
    <h2>4. Thư Viện Hướng Dẫn Miễn Phí &amp; Soi Giá Kèo Mall Độc Lập</h2>
    <div class="grid">
      <div>
        <b>Bộ Công Cụ &amp; Hướng Dẫn Chủ Shop</b>
        <ul style="margin:6px 0;padding-left:18px;font-size:14px">
          <li><a href="./gop-hoa-don-dien-tu-xml-sang-excel.html">Gộp Hóa Đơn Điện Tử XML / .zip Sang Excel (NĐ 70)</a></li>
          <li><a href="./gop-file-csv-don-hang-shopee-tiktok.html">Gộp &amp; Khử Trùng CSV Shopee / TikTok</a></li>
          <li><a href="./tinh-phi-san-shopee-2026.html">Máy Tính Phí Sàn &amp; Đối Soát NĐ 117/2025</a></li>
          <li><a href="./google-apps-script-bao-cao-telegram.html">Apps Script Báo Cáo Sheets &rarr; Telegram</a></li>
          <li><a href="./lam-sach-link-shopee.html">Làm Sạch Link Shopee Bỏ Tracking</a></li>
          <li><a href="./deal-shopee-mall-duoi-300k.html">Top 4 Kèo Mall Dưới 300k Đúng Giá Thật</a></li>
          <li><a href="./kiem-tra-seo-ai-website.html">Khám SEO &amp; AI Search Website (99k T+0)</a></li>
          <li><a href="./demos/kiotviet-ai-hub.html">Demo Bot AI KiotViet &amp; Đối Soát Tồn Kho</a></li>
          <li><a href="./demos/camera-ai-dashboard.html">Demo Hệ Thống Camera AI Shop Bán Lẻ</a></li>
        </ul>
      </div>
      <div>
        <b>Trang Soi Giá Chi Tiết (8 Sản Phẩm Mall)</b>
        <ul style="margin:6px 0;padding-left:18px;font-size:14px">
          ${PRODUCTS.map((p) => `<li><a href="./soi-gia/${p.slug}">${esc(p.name)} (${esc(p.price)})</a></li>`).join("")}
        </ul>
      </div>
    </div>
  </section>
<!-- SEO_NAV_END -->`;

  html = html.replace(/\s*<!-- SEO_NAV_START -->[\s\S]*?<!-- SEO_NAV_END -->\s*/g, "\n");
  html = html.replace("</main>", `${navBlock}\n</main>`);
  fs.writeFileSync(indexPath, html, "utf8");

  writeFileEnsure(path.join(DOCS, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY + "\n");

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${ALL_URLS.map((u) => `  <url><loc>${u}</loc></url>`).join("\n")}
</urlset>
`;
  writeFileEnsure(path.join(DOCS, "sitemap.xml"), sitemap);

  const llms = `# Bộ Công Cụ Tự Động Hóa Chủ Shop Shopee / TikTok 2026

## Công Cụ Trực Tuyến Miễn Phí (100% Offline Trên Trình Duyệt)
- Trang chính Gộp CSV Shopee/TikTok & Đặt Việc Tự Động Hóa: ${BASE_URL}/index.html
- Gộp Hóa Đơn Điện Tử XML & .zip Sang Excel (NĐ 70/2025 & NĐ 117/2025): ${BASE_URL}/gop-hoa-don-dien-tu-xml-sang-excel.html
- Hướng dẫn Gộp & Khử Trùng CSV Shopee/TikTok: ${BASE_URL}/gop-file-csv-don-hang-shopee-tiktok.html
- Máy Tính Phí Sàn Shopee 2026 & Đối Soát Thuế NĐ 117/2025: ${BASE_URL}/tinh-phi-san-shopee-2026.html
- Code Google Apps Script Gửi Báo Cáo Telegram Mỗi Sáng: ${BASE_URL}/google-apps-script-bao-cao-telegram.html
- Công Cụ Làm Sạch Link Shopee & Tách Shop/Item ID: ${BASE_URL}/lam-sach-link-shopee.html
- Top Kèo Shopee Mall Dưới 300k Đúng Giá Thật: ${BASE_URL}/deal-shopee-mall-duoi-300k.html
- Khám SEO Kỹ Thuật & Độ Sẵn Sàng AI Search (99k–299k VietQR T+0): ${BASE_URL}/kiem-tra-seo-ai-website.html
- Demo Trợ Lý AI Kho KiotViet & Cảnh Báo Lệch Tồn: ${BASE_URL}/demos/kiotviet-ai-hub.html
- Demo Camera AI Đếm Khách & An Ninh Shop Bán Lẻ: ${BASE_URL}/demos/camera-ai-dashboard.html

## Đặt Dịch Vụ Tự Động Hóa Việc Nhỏ (API D1)
- Endpoint nhận yêu cầu: ${WORKER_URL}/#tab-gigs

## Trang Soi Giá Sản Phẩm Shopee Mall
${PRODUCTS.map((p) => `- ${p.name} (${p.price}): ${BASE_URL}/soi-gia/${p.slug}`).join("\n")}
`;
  writeFileEnsure(path.join(DOCS, "llms.txt"), llms);
}

buildToolPages();
buildProductPages();
updateIndexAndFeeds();
console.log(JSON.stringify({ ok: true, totalUrls: ALL_URLS.length, indexNowKey: INDEXNOW_KEY }));
