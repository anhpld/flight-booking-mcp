# flight-booking-mcp

Hệ thống đặt vé máy bay **giả lập**, cung cấp dưới dạng **MCP server** để hệ thống khác (agent AI, service…) gọi qua tool,
kèm **trang quản trị web** (Node.js/Express, cùng process, cùng dữ liệu). Toàn bộ dữ liệu là giả. Hãng bay là hư cấu, sân bay là thật (Việt Nam + khu vực), tiền tệ VND.

## Chạy

```bash
npm install
npm run build
npm start                 # HTTP: MCP ở http://127.0.0.1:3000/mcp, quản trị ở http://127.0.0.1:3000/admin/
npm run start:stdio       # stdio (Claude Desktop, Cursor, MCP Inspector…), không có trang quản trị
npm test                  # 22 test: nghiệp vụ, gọi thật qua MCP client, API quản trị qua HTTP
npm run dev               # HTTP, tự reload khi sửa code
```

Biến môi trường:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `3000` | Cổng HTTP |
| `HOST` | `127.0.0.1` | Đặt `0.0.0.0` để máy khác gọi được |
| `MCP_AUTH_TOKEN` | (trống) | Nếu đặt, mọi request `/mcp` phải có `Authorization: Bearer <token>` |
| `ADMIN_PASSWORD` | (trống) | Nếu đặt, trang `/admin` yêu cầu đăng nhập: user `admin` + mật khẩu này. **Nên đặt khi `HOST=0.0.0.0`** |
| `ENABLE_ADMIN_TOOLS` | `true` | `false` để ẩn các tool `admin_*` và tắt trang `/admin` |
| `HOLD_MINUTES` | `30` | Thời gian giữ chỗ khi chưa thanh toán |
| `DATA_FILE` | (trống) | File JSON lưu booking. Để trống thì chỉ lưu trong RAM, restart là mất |

Docker:

```bash
docker build -t flight-booking-mcp .
docker run -p 3000:3000 -e MCP_AUTH_TOKEN=secret -e ADMIN_PASSWORD=matkhau -v $PWD/data:/app/data flight-booking-mcp
```

Kết nối từ client MCP (stdio):

```json
{
  "mcpServers": {
    "flight-booking": { "command": "node", "args": ["/đường/dẫn/flight-booking-mcp/dist/stdio.js"] }
  }
}
```

Qua HTTP: URL `http://<host>:3000/mcp`, kèm header `Authorization: Bearer <token>` nếu có đặt token.

## Trang quản trị (`/admin/`)

HTML/CSS/JS thuần (`public/admin/`), không cần build frontend. Gọi API JSON `/admin/api/*` của cùng server, nên mọi đặt chỗ do hệ thống khác tạo qua MCP hiện ngay ở đây.

- **Tổng quan**: số đặt chỗ theo trạng thái, doanh thu đã thu/đã hoàn/thực thu, chuyến sắp bay có khách, chặng đặt nhiều, đặt chỗ mới nhất.
- **Đặt chỗ**: tìm theo PNR, email, SĐT, tên; lọc theo trạng thái, chuyến bay; xem chi tiết (hành khách, chặng, ghế, hành lý, giao dịch, hoàn tiền từng dòng); **ghi nhận chuyển khoản** cho đặt chỗ còn nợ; **huỷ** (hoàn theo điều kiện vé).
- **Chuyến bay**: xem lịch bay theo chặng + ngày (kể cả chuyến đã huỷ/đã bay) hoặc các chuyến có khách; mỗi chuyến có ghế trống, giá thấp nhất, số khách. Bấm "Quản lý" để **cho trễ, huỷ chuyến, đổi cổng, nhân giá**, khôi phục mặc định, xem sơ đồ ghế và các đặt chỗ trên chuyến.
- **Hệ thống**: **tua đồng hồ** (+30 phút, +2 giờ, +1 ngày, +7 ngày, tuỳ ý, về giờ thật), xoá toàn bộ dữ liệu, thông tin kết nối MCP, bảng loại vé.

API quản trị (cùng xác thực Basic):

| Method | Đường dẫn | Việc |
|---|---|---|
| GET | `/admin/api/stats` | Thống kê + giờ hệ thống |
| GET | `/admin/api/bookings?status=&query=&flightId=&limit=&offset=` | Danh sách đặt chỗ |
| GET | `/admin/api/bookings/:pnr` | Chi tiết |
| POST | `/admin/api/bookings/:pnr/pay` `{method: "BANK_TRANSFER"\|"EWALLET"}` | Ghi nhận thanh toán số còn nợ |
| POST | `/admin/api/bookings/:pnr/cancel` `{reason?}` | Huỷ |
| GET | `/admin/api/flights?origin=&destination=&date=` | Mọi chuyến của chặng trong ngày |
| GET | `/admin/api/flights/booked` | Các chuyến đang có khách |
| GET | `/admin/api/flights/:flightId/seats` | Sơ đồ ghế |
| POST | `/admin/api/flights/:flightId` `{status?, delayMinutes?, gate?, priceMultiplier?, clear?}` | Chỉnh chuyến |
| POST | `/admin/api/clock` `{advanceMinutes?, reset?}` | Tua đồng hồ |
| POST | `/admin/api/reset` `{confirm: true}` | Xoá dữ liệu |
| GET | `/admin/api/airports`, `/admin/api/fare-rules` | Dữ liệu tham chiếu |

## Tool MCP

| Tool | Việc |
|---|---|
| `list_airports` | Danh sách sân bay, tìm theo mã/tên/thành phố (có dấu hay không dấu đều được: "Hà Nội", "sai gon") |
| `search_flights` | Tìm chuyến bay một chiều hoặc khứ hồi (`returnDate`), lọc theo hạng/hãng/giá, sắp xếp theo giờ/giá/thời gian bay |
| `get_flight` | Chi tiết một chuyến: số ghế còn từng khoang, giá từng loại vé theo số khách |
| `get_flight_status` | Trạng thái theo số hiệu + ngày (đúng giờ/trễ/lên máy bay/đã cất cánh/huỷ, cổng) |
| `get_seat_map` | Sơ đồ ghế: ghế trống/đã có người, cửa sổ/lối đi, hàng rộng chân, phí ghế theo loại vé |
| `get_fare_rules` | Điều kiện các loại vé (hành lý, hoàn/đổi, chọn ghế) và cách tính giá |
| `create_booking` | Tạo đặt chỗ → `HELD`, giữ ghế đến `holdExpiresAt`, chốt giá. Hỗ trợ `idempotencyKey` |
| `get_booking` | Tra cứu theo PNR + họ của một hành khách |
| `select_seats` | Chọn/đổi ghế |
| `add_baggage` | Mua thêm hành lý ký gửi (10/15/20/30/40 kg) |
| `pay_booking` | Thanh toán giả → `TICKETED`, xuất số vé |
| `cancel_booking` | Huỷ, hoàn tiền theo điều kiện vé |
| `admin_list_bookings` | Danh sách booking, lọc theo trạng thái/chuyến/PNR/email/tên |
| `admin_get_booking` | Xem booking không cần họ |
| `admin_update_flight` | Giả lập sự cố: trễ chuyến, huỷ chuyến, đổi cổng, nhân giá |
| `admin_stats` | Thống kê số booking, doanh thu, chặng bán chạy |
| `admin_time_travel` | Tua đồng hồ hệ thống (test hết hạn giữ chỗ, giá sát ngày bay…) |
| `admin_reset` | Xoá toàn bộ booking và override |

Kết quả luôn là JSON (dạng text). Khi lỗi nghiệp vụ: `isError: true` và `{ "error": { "code", "message", "details"? } }`, ví dụ `SOLD_OUT`, `BOOKING_EXPIRED`, `PAYMENT_FAILED`, `SEAT_TAKEN`, `PASSENGER_TYPE_MISMATCH`.
Khi sai kiểu tham số (thiếu field, sai định dạng ngày), chính SDK MCP trả về lỗi text `MCP error -32602: Input validation error…`.

Giờ bay là giờ địa phương của sân bay, có múi giờ (`2027-01-12T08:15:00+07:00`). Các mốc như `createdAt`, `holdExpiresAt` là UTC.

## Luồng điển hình

```
search_flights {origin:"HAN", destination:"SGN", departureDate:"2027-01-12", returnDate:"2027-01-15", adults:2}
  → lấy flightId của chiều đi và chiều về
create_booking {segments:[{flightId:"SM214-HAN-SGN-20270112", fareCode:"ECO_STANDARD"}, {...chiều về}],
                passengers:[{type:"ADT", firstName:"Van An", lastName:"Nguyen", dateOfBirth:"1990-05-01"}, ...],
                contact:{email:"a@example.com", phone:"0901234567"}}
  → pnr "K7M2QX", status HELD, passenger P1.., segment S1..
select_seats {pnr, lastName:"Nguyen", seats:[{passengerId:"P1", segmentId:"S1", seatNumber:"12A"}]}   (tuỳ chọn)
pay_booking  {pnr, lastName:"Nguyen", method:"CARD", card:{number:"4111111111111111", holderName:"NGUYEN VAN AN", expiry:"12/29", cvv:"123"}}
  → status TICKETED, mỗi hành khách có ticketNumber
cancel_booking {pnr, lastName:"Nguyen"}  → refund theo điều kiện vé
```

Mỗi booking trả về có `nextActions` gợi ý bước tiếp theo, tiện cho agent.

## Dữ liệu giả hoạt động thế nào

- **Chuyến bay sinh tất định** từ (chặng, ngày): cùng chặng + ngày luôn ra cùng chuyến, cùng giờ, cùng ghế đã có người. Không cần database cho chuyến bay; chỉ booking và override admin được lưu. `flightId` = `số hiệu-đi-đến-ngày` (vd `SM214-HAN-SGN-20270112`).
- **Mạng bay**: nội địa luôn qua HAN, SGN hoặc DAD (VII→BMV không có bay thẳng, kết quả rỗng sẽ giải thích); quốc tế từ HAN, SGN, DAD, CXR, PQC, HPH. HAN–SGN dày nhất (~20 chuyến/ngày), chặng lẻ có thể không bay mỗi ngày (kết quả rỗng gợi ý `alternativeDates`).
- **Hãng** (hư cấu): `SM` Sao Mai Airlines và `MK` Mekong Air (đủ hạng), `CD` Canh Dieu Jet (giá rẻ, chỉ phổ thông, A320neo).
- **Máy bay**: A321 (2 hàng thương gia + 28 hàng phổ thông), A320neo (180 ghế phổ thông), Boeing 787-9 cho chặng > 2500 km.
- **Giá** = theo khoảng cách × giờ bay (cao điểm sáng/chiều, rẻ đêm) × số ngày đặt trước (≤3 ngày ×1.6, ≥45 ngày ×0.9) × cuối tuần × mùa cao điểm (cuối năm ×1.15, Tết 28/1–14/2/2027 ×1.5, 30/4 ×1.3) × độ đầy chuyến × hệ số loại vé. Trẻ em 75%, em bé 10%. Thuế: VAT 10% + phí sân bay (nội địa 100.000, quốc tế 450.000).
- **Loại vé**: `ECO_LITE` (chỉ xách tay, không hoàn, ghế mất phí, đóng bán khi khoang gần đầy), `ECO_STANDARD` (20 kg, hoàn mất 500.000), `ECO_FLEX` (30 kg, hoàn mất 100.000), `BUS_STANDARD` (40 kg), `BUS_FLEX` (50 kg, hoàn miễn phí).
- **Hành khách**: loại phải khớp tuổi vào ngày bay đầu (ADT ≥12, CHD 2–11, INF <2), em bé không nhiều hơn người lớn, tối đa 9 ghế. Tên tự bỏ dấu, viết hoa ("Nguyễn Văn An" → `NGUYEN` / `VAN AN`). Chặng quốc tế bắt buộc hộ chiếu còn hạn ≥ 6 tháng sau ngày bay cuối.
- **Thanh toán giả**: `BANK_TRANSFER`, `EWALLET` luôn thành công. Thẻ phải qua Luhn:

  | Số thẻ | Kết quả |
  |---|---|
  | `4111111111111111` (hoặc thẻ hợp lệ bất kỳ) | Thành công |
  | `4000000000000002` | `CARD_DECLINED` |
  | `4000000000009995` | `INSUFFICIENT_FUNDS` |
  | `4000000000000119` | `PROCESSING_ERROR` |
  | hạn thẻ đã qua | `CARD_EXPIRED` |

  Thanh toán lỗi được ghi lại, booking vẫn `HELD` để thử lại.
- **Hoàn tiền**: vé hoàn được = giá vé − phí hoàn; vé không hoàn = chỉ trả thuế + phí sân bay; chuyến bị hãng huỷ (`admin_update_flight` status `CANCELLED`) = hoàn 100% kể cả ghế, hành lý; chặng đã bay = 0.
- **Giữ chỗ** hết hạn sau `HOLD_MINUTES` (hoặc 45 phút trước giờ bay) → `EXPIRED`, ghế được nhả. Đặt chỗ/chọn ghế đóng 45 phút trước giờ bay.

## Cấu trúc code

```
src/data.ts      dữ liệu tham chiếu: sân bay, hãng, loại vé, máy bay, phí ghế/hành lý, mùa cao điểm, thẻ test
src/flights.ts   sinh lịch bay và chuyến bay tất định
src/service.ts   nghiệp vụ: tìm, giá, ghế, booking, thanh toán, huỷ, admin, lưu file
src/server.ts    khai báo tool MCP (zod schema + mô tả cho agent)
src/admin.ts     API quản trị /admin/api + phục vụ giao diện, Basic auth
src/app.ts       ghép Express: /mcp (Streamable HTTP, bearer token), /admin, /health
src/http.ts      đọc biến môi trường, chạy app.ts
src/stdio.ts     MCP qua stdio
public/admin/    giao diện quản trị (index.html, app.css, app.js)
test/            node:test qua tsx
```

Muốn thêm sân bay/hãng/loại vé: sửa `src/data.ts`. Muốn thêm tool: thêm hàm trong `BookingService` rồi `registerTool` trong `src/server.ts`.
