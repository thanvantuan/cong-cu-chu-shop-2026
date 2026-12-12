/**
 * Google Apps Script: Tự động tổng hợp đơn hàng từ Google Sheets & gửi báo cáo về Telegram mỗi sáng.
 * Hướng dẫn:
 * 1. Mở Google Sheets -> Tiện ích mở rộng -> Apps Script -> Dán đoạn mã này vào.
 * 2. Điền TELEGRAM_BOT_TOKEN và TELEGRAM_CHAT_ID (lấy từ @BotFather và @userinfobot).
 * 3. Đặt Trình kích hoạt (Triggers) chạy hàm guiBaoCaoMoiSang lúc 08:00 hằng ngày.
 */

const CONFIG = {
  SHEET_NAME: "DonHang",
  TELEGRAM_BOT_TOKEN: "DIEN_TOKEN_BOT_CUA_BAN",
  TELEGRAM_CHAT_ID: "DIEN_CHAT_ID_CUA_BAN",
};

function guiBaoCaoMoiSang() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.getSheets()[0];
  const rows = sheet.getDataRange().getValues();
  if (rows.length < 2) return;

  let tongDon = 0;
  let tongDoanhThu = 0;
  let donHuy = 0;

  for (let i = 1; i < rows.length; i++) {
    const trangThai = String(rows[i][1] || "").toLowerCase();
    const giaTri = Number(rows[i][2] || 0);
    if (!rows[i][0]) continue;
    if (trangThai.includes("hủy") || trangThai.includes("cancel")) {
      donHuy += 1;
      continue;
    }
    tongDon += 1;
    tongDoanhThu += Number.isFinite(giaTri) ? giaTri : 0;
  }

  const msg =
    "📊 BÁO CÁO ĐƠN HÀNG TỰ ĐỘNG (" +
    Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "dd/MM/yyyy") +
    ")\n• Đơn hợp lệ: " +
    tongDon +
    "\n• Doanh thu: " +
    tongDoanhThu.toLocaleString("vi-VN") +
    "đ\n• Đơn hủy: " +
    donHuy;

  UrlFetchApp.fetch(
    "https://api.telegram.org/bot" + CONFIG.TELEGRAM_BOT_TOKEN + "/sendMessage",
    {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ chat_id: CONFIG.TELEGRAM_CHAT_ID, text: msg }),
    }
  );
}
