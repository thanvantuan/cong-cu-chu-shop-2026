#!/usr/bin/env python3
"""
Gộp và làm sạch nhiều tệp CSV đơn hàng Shopee / TikTok Shop (thư viện chuẩn Python, chạy không cần cài thêm gói).
Ví dụ dùng:
  python scripts/gop-don-excel-csv-shopee.py --input-dir ./csv-don-hang --out ./tong-hop-don.csv
  python scripts/gop-don-excel-csv-shopee.py --self-test
"""
from __future__ import annotations

import argparse
import csv
import tempfile
from pathlib import Path


def parse_money(raw: str | float | int | None) -> float:
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw or "").strip().replace("₫", "").replace("đ", "").replace(" ", "")
    if not s:
        return 0.0
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        parts = s.split(",")
        if len(parts[-1]) == 3:
            s = s.replace(",", "")
        else:
            s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return 0.0


def merge_order_csvs(input_dir: Path, out_csv: Path) -> dict[str, float | int]:
    csv_files = sorted(input_dir.glob("*.csv"))
    seen_orders: dict[str, dict[str, str]] = {}
    total_rows = 0

    for f in csv_files:
        with f.open("r", encoding="utf-8-sig", newline="") as fp:
            reader = csv.DictReader(fp)
            if not reader.fieldnames:
                continue
            for row in reader:
                total_rows += 1
                norm = {str(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
                order_id = (
                    norm.get("order id")
                    or norm.get("order_id")
                    or norm.get("mã đơn hàng")
                    or norm.get("ma don hang")
                    or ""
                )
                if not order_id:
                    continue
                status = (
                    norm.get("order status")
                    or norm.get("order_status")
                    or norm.get("trạng thái đơn hàng")
                    or "unknown"
                )
                amount = parse_money(
                    norm.get("purchase value(₫)")
                    or norm.get("order_amount")
                    or norm.get("tổng giá bán (sản phẩm)")
                    or norm.get("tong thanh toan")
                    or 0
                )
                product = (
                    norm.get("item name")
                    or norm.get("tên sản phẩm")
                    or norm.get("product_name")
                    or ""
                )
                seen_orders[order_id] = {
                    "ma_don": order_id,
                    "trang_thai": status,
                    "san_pham": product,
                    "gia_tri_vnd": f"{amount:.0f}",
                    "nguon_tep": f.name,
                }

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", encoding="utf-8-sig", newline="") as fp:
        writer = csv.DictWriter(fp, fieldnames=["ma_don", "trang_thai", "san_pham", "gia_tri_vnd", "nguon_tep"])
        writer.writeheader()
        for item in seen_orders.values():
            writer.writerow(item)

    total_revenue = sum(float(item["gia_tri_vnd"]) for item in seen_orders.values())
    return {
        "filesScanned": len(csv_files),
        "rowsRead": total_rows,
        "uniqueOrders": len(seen_orders),
        "totalRevenueVnd": round(total_revenue),
    }


def run_self_test() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        (tmp_path / "thang11.csv").write_text(
            "Order id,Order Status,Item Name,Purchase Value(₫)\n"
            'ORD001,Completed,Noi chien Hafele,"1,250,000"\n'
            "ORD002,Pending,Sac Baseus,689000\n",
            encoding="utf-8-sig",
        )
        (tmp_path / "thang12.csv").write_text(
            "Order id,Order Status,Item Name,Purchase Value(₫)\n"
            "ORD002,Completed,Sac Baseus,689000\n"
            "ORD003,Completed,Sua rua mat Cosrx,61000\n",
            encoding="utf-8-sig",
        )
        out_file = tmp_path / "out.csv"
        stats = merge_order_csvs(tmp_path, out_file)
        assert stats["filesScanned"] == 2
        assert stats["rowsRead"] == 4
        assert stats["uniqueOrders"] == 3
        assert stats["totalRevenueVnd"] == 2_000_000
        assert out_file.exists()
        print("SELF_TEST_OK:", stats)


def main() -> None:
    parser = argparse.ArgumentParser(description="Gộp CSV đơn hàng Shopee / TikTok Shop không trùng lặp mã đơn.")
    parser.add_argument("--input-dir", type=Path, help="Thư mục chứa các file .csv")
    parser.add_argument("--out", type=Path, default=Path("tong-hop-don.csv"), help="Đường dẫn file CSV đầu ra")
    parser.add_argument("--self-test", action="store_true", help="Chạy kiểm thử tự động trong thư mục tạm")
    args = parser.parse_args()

    if args.self_test:
        run_self_test()
        return
    if not args.input_dir:
        parser.error("Cần truyền --input-dir hoặc --self-test")
    stats = merge_order_csvs(args.input_dir, args.out)
    print("HOAN_TAT:", stats)


if __name__ == "__main__":
    main()
