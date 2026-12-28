# flight-booking-mcp

Hệ thống đặt vé máy bay **giả lập**, cung cấp dưới dạng **MCP server** để agent AI tư vấn và đặt vé cho khách như nhân viên phòng vé thật: tìm chuyến → khách chọn → hỏi thông tin hành khách, giấy tờ, hành lý, ghế → xác nhận → xuất vé.
Kèm **trang web** (cùng process, cùng dữ liệu) có hai chế độ: **Khách hàng** (tìm chuyến, đặt vé, chọn ghế trên sơ đồ, xem vé đã đặt) và **Admin** (quản lý chuyến bay: đổi giờ bay, khoá ghế; đặt chỗ; xem ghế trống/đã bán).

Hãng bay: **Vietnam Airlines** (VN), **Bamboo Airways** (QH), **Vietjet Air** (VJ, giá rẻ). Sân bay là thật (Việt Nam + khu vực). Lịch bay, giá, đặt chỗ đều là dữ liệu giả. Tiền tệ VND. **Không có thanh toán**: đặt xong là xác nhận và xuất vé ngay.

## Chạy

```bash
npm install
npm run build
npm start                 # HTTP: trang web ở http://127.0.0.1:8000/, MCP ở /mcp
npm run start:stdio       # stdio (Claude Desktop, Cursor, MCP Inspector…), không có trang web
npm run dev               # HTTP, tự reload khi sửa code
npm test                  # test nghiệp vụ, gọi thật qua MCP client, chuẩn Weaver, API khách và quản trị qua HTTP
python3 scripts/check_contract.py --publish   # kiểm tra chuẩn Weaver trước khi đăng ký (Windows: py -3)
```

Biến môi trường (chạy local có thể ghi vào file `.env` ở thư mục dự án: `cp .env.example .env` rồi điền; biến môi trường thật được ưu tiên hơn file, dòng để trống thì dùng mặc định; `.env` không được commit. Khi deploy thì đặt biến trong phần cấu hình của nền tảng):

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `8000` | Cổng HTTP (Weaver gọi cổng 8000) |
| `HOST` | `127.0.0.1` | Đặt `0.0.0.0` để máy khác gọi được |
| `MCP_AUTH_TOKEN` | (trống) | Nếu đặt, mọi request `/mcp` phải có `Authorization: Bearer <token>`. **Để trống khi chạy với Weaver** (Weaver không gửi token này) |
| `ADMIN_PASSWORD` | (trống) | Nếu đặt, API quản trị `/admin/api` yêu cầu đăng nhập (trình duyệt tự hỏi khi mở chế độ Admin): user `admin` + mật khẩu này. **Nên đặt khi `HOST=0.0.0.0`** |
| `ENABLE_ADMIN` | `true` | `false` để tắt API quản trị và ẩn chế độ Admin |
| `DATA_FILE` | `data/state.json` | File JSON lưu đặt chỗ và chuyến bay admin thêm (mặc định nằm trong thư mục dự án, dù chạy từ đâu). `memory` = chỉ lưu RAM, restart là mất. Bỏ qua khi có `S3_BUCKET` |
| `S3_BUCKET` | (trống) | Nếu đặt, dữ liệu lưu trên S3 thay vì file: tải về khi khởi động, ghi đè lên S3 (chạy nền) sau mỗi thay đổi, khi tắt (SIGTERM) chờ ghi xong tối đa 10 giây. **Chỉ chạy 1 bản server** cho mỗi file, nếu không các bản ghi đè nhau. Nên bật Versioning cho bucket |
| `S3_KEY` | `flight-booking/state.json` | Đường dẫn file trong bucket |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | (trống) | Quyền S3 theo cách chuẩn của AWS SDK: biến môi trường, `~/.aws/credentials` hoặc IAM role (trên AWS thì không cần key). Cần quyền `s3:GetObject` và `s3:PutObject` trên file đó. Thiếu quyền thì server dừng ngay khi khởi động |

Docker:

```bash
docker build -t flight-booking-mcp .
docker run -p 8000:8000 -e MCP_AUTH_TOKEN=secret -e ADMIN_PASSWORD=matkhau -v $PWD/data:/app/data flight-booking-mcp
# hoặc lưu trên S3:
docker run -p 8000:8000 -e MCP_AUTH_TOKEN=secret -e ADMIN_PASSWORD=matkhau -e S3_BUCKET=my-bucket -e AWS_REGION=ap-southeast-1   -e AWS_ACCESS_KEY_ID=... -e AWS_SECRET_ACCESS_KEY=... flight-booking-mcp
```

Container chạy bằng user `node` (uid 1000), không phải root: thư mục mount vào `/app/data` phải cho uid này ghi (Linux: `sudo chown 1000 data`).

`GET /health` trả về HTTP `200` với `{"status":"ok"}` khi máy chủ HTTP phản hồi. Endpoint không yêu cầu token và chỉ kiểm tra máy chủ HTTP. Docker tự gọi endpoint này qua cổng `PORT` bên trong container để cập nhật trạng thái health.

```bash
curl -fsS http://127.0.0.1:8000/health
```

Kết nối từ client MCP (stdio):

```json
{
  "mcpServers": {
    "flight-booking": { "command": "node", "args": ["/đường/dẫn/flight-booking-mcp/dist/stdio.js"] }
  }
}
```

Qua HTTP: URL `http://<host>:8000/mcp`, kèm header `Authorization: Bearer <token>` nếu có đặt token. Client gọi `initialize` trước, rồi gửi lại header `Mcp-Session-Id` nhận được ở mọi request sau (client MCP chuẩn tự làm việc này).

## Chuẩn Weaver

MCP theo chuẩn trong [`CONTRACT.md`](CONTRACT.md) để đăng ký được vào Weaver:

- `GET /register` (công khai, không cần session) trả về danh sách tool, schema và tài liệu từng tool.
- `POST /mcp`: giao thức `2024-11-05`, bắt buộc `Mcp-Session-Id`. Session nằm trong RAM, hết hạn sau 24 giờ không dùng, mất khi restart (client gọi lại `initialize`). Mọi lỗi JSON-RPC trả HTTP `200`; riêng sai bearer token là `401`, sai method là `405`.
- Mỗi tool có một file hướng dẫn cho agent trong [`registry_docs/`](registry_docs/). Mục `## Audience` ở đó quyết định ai được dùng tool: cả 7 tool đang để `internal | none` (nhân viên, không cần tài khoản kết nối). Muốn đổi thì sửa dòng này rồi chạy lại Setup trên Weaver.
- Tên tool nằm trong `contract/tools.json`, mã lỗi trong `contract/error-codes.json`. Server không khởi động nếu tên tool trong code, `contract/tools.json` và `registry_docs/` lệch nhau.
- Chỉ chạy **một bản server**: session và dữ liệu nằm trong process. Lưu dữ liệu qua volume hoặc S3.

Tài liệu thiết kế: [`design.md`](design.md) và [`docs/`](docs/). Các thay đổi không tương thích với client cũ: [`docs/changelog/CHANGELOG.md`](docs/changelog/CHANGELOG.md).

## Trang web (`/`)

HTML + JS thuần (`public/`), style bằng **Tailwind CSS** nạp qua CDN (`@tailwindcss/browser@4`, trình duyệt cần có mạng), không cần build frontend. Đường dẫn cũ `/admin/` chuyển về chế độ Admin. Nút chuyển **Khách hàng / Admin** ở góc phải thanh trên.

**Khách hàng** (gọi API công khai `/api`):
- **Tìm chuyến bay**: **một chiều hoặc khứ hồi**, chặng, ngày đi (và ngày về), số người lớn/trẻ em/em bé → danh sách chuyến với giá từng loại vé (giá 1 người lớn và tổng cả đoàn). Khứ hồi: bước 1 chọn chuyến + loại vé chiều đi, bước 2 chọn chiều về (chuyến về phải cất cánh sau khi chiều đi hạ cánh ít nhất 60 phút).
- **Đặt vé**: chọn loại vé (khứ hồi: mỗi chiều một loại vé) → nhập từng hành khách (danh xưng, họ và tên trong một ô, ngày sinh, quốc tịch, giấy tờ bắt buộc: CCCD hoặc hộ chiếu + số, hành lý thêm) → **chọn ghế trên sơ đồ** (xanh: trống, xám: đã có người, rộng chân có viền; phí ghế theo loại vé) ; khứ hồi chọn ghế từng chiều qua 2 tab Chiều đi / Chiều về → liên hệ → xem tạm tính → đặt. Khứ hồi là một mã đặt chỗ gồm 2 chặng. Xác nhận và xuất vé ngay.
- **Vé của tôi**: tra cứu bằng mã đặt chỗ + họ; các vé đã đặt trên trình duyệt này được nhớ lại (localStorage).

**Admin** (gọi `/admin/api`):
- **Chuyến bay**: tìm theo chặng + ngày (mặc định HAN → SGN hôm nay), hiển thị giống trang khách (chỉ chuyến còn đặt được: chưa tới 45 phút trước giờ bay), kèm ghế trống, số khách, giá từ. Bấm **Sửa** ở một chuyến (mọi chuyến, kể cả chuyến hệ thống sinh): **đổi giờ khởi hành và thời gian bay** (ngày và chặng giữ nguyên; vé đã đặt hiển thị giờ mới), **khoá / mở từng ghế** trên sơ đồ (ghế khoá không bán; ghế đã có người thì không khoá được), bấm ghế khách đã chọn để mở đặt chỗ. **Thêm chuyến bay**; xoá chuyến admin thêm nếu chưa có đặt chỗ.
- **Đặt chỗ**: tìm theo mã, email, SĐT, tên; lọc trạng thái, chuyến; xem chi tiết; **huỷ** (hoàn theo điều kiện vé). Cột "Kênh": Web hoặc Trợ lý AI (MCP).
- **Hệ thống**: thông tin kết nối MCP, xoá toàn bộ dữ liệu, bảng hãng bay và loại vé.

API khách hàng (không cần đăng nhập). **Tài liệu đầy đủ** (tham số, kiểu dữ liệu, ví dụ request/response, mã lỗi): mở **`/docs`**, ví dụ http://localhost:8000/docs. Nguồn là file OpenAPI 3.1 [`public/openapi.yaml`](public/openapi.yaml), tải ở `/openapi.yaml` để nhập vào Postman/Insomnia hoặc sinh code client.

| Method | Đường dẫn | Việc |
|---|---|---|
| GET | `/api/info` | `{admin}`: server có bật quản trị không |
| GET | `/api/airports` | Danh sách sân bay |
| GET | `/api/fare-rules` | Hãng, loại vé, giá gói hành lý |
| GET | `/api/flights?origin=&destination=&date=&adults=&children=&infants=` | Tìm chuyến còn đặt được (giá theo số khách) |
| GET | `/api/flights/:flightId?adults=&children=&infants=` | Chi tiết một chuyến + các loại vé |
| GET | `/api/flights/:flightId/seats` | Sơ đồ ghế: ghế trống/đã có người theo hàng, phí ghế theo loại vé |
| POST | `/api/bookings` (giống input `create_booking`) | Đặt vé (kèm ghế, hành lý), trả về mã đặt chỗ + số vé |
| GET | `/api/bookings/:pnr?name=` | Xem đặt chỗ (cần họ tên đầy đủ của một hành khách) |

API quản trị (cùng xác thực Basic):

| Method | Đường dẫn | Việc |
|---|---|---|
| GET | `/admin/api/bookings?status=&query=&flightId=&limit=&offset=` | Danh sách đặt chỗ |
| GET | `/admin/api/bookings/:pnr` | Chi tiết |
| POST | `/admin/api/bookings/:pnr/cancel` `{reason?}` | Huỷ |
| GET | `/admin/api/flights?origin=&destination=&date=` | Các chuyến của chặng trong ngày, chỉ chuyến còn đặt được (kèm giá các loại vé) |
| POST | `/admin/api/flights` `{airline, flightNumber, origin, destination, date, departureTime, durationMinutes?, aircraft?, basePrice?}` | Thêm chuyến |
| DELETE | `/admin/api/flights/:flightId` | Xoá chuyến admin thêm (khi chưa có đặt chỗ) |
| PATCH | `/admin/api/flights/:flightId` `{departureTime?, durationMinutes?}` | Đổi giờ khởi hành (HH:MM giờ địa phương) / thời gian bay của bất kỳ chuyến nào chưa khởi hành |
| GET | `/admin/api/flights/:flightId/seats` | Sơ đồ ghế + `occupants` (ghế nào, khách nào, mã đặt chỗ nào) + `blockedSeats` |
| POST | `/admin/api/flights/:flightId/seats/:seat` `{blocked}` | Khoá (`true`) / mở (`false`) một ghế |
| GET | `/admin/api/airports`, `/admin/api/fare-rules` | Dữ liệu tham chiếu |
| POST | `/admin/api/reset` `{confirm: true}` | Xoá toàn bộ đặt chỗ, chuyến admin thêm, giờ đã đổi và ghế đã khoá |

## Tool MCP

MCP chỉ phục vụ khách: **đặt vé, tra cứu, huỷ vé** (7 tool). Không có đổi ghế hay mua thêm hành lý sau khi đặt.

| Tool | Việc |
|---|---|
| `list_airports` | Danh sách sân bay, tìm theo mã/tên/thành phố (có dấu hoặc không), kèm ngày hôm nay ở Việt Nam. Không khớp sân bay nào thì trả lỗi `UNKNOWN_AIRPORT` |
| `search_flights` | Tìm chuyến một chiều hoặc khứ hồi (`returnDate`), lọc hãng (`VN`, `QH`, `VJ`)/khoang/giá, sắp xếp. Mỗi chuyến có giá và hành lý của 3 hạng vé |
| `get_flight` | Chi tiết chuyến, ghế trống từng khoang, giá các hạng vé theo số khách, **giá gói hành lý thêm** |
| `get_seat_map` | Sơ đồ ghế: ghế trống/đã có người, phí ghế theo hạng vé |
| `create_booking` | Đặt vé (một chiều, khứ hồi hoặc nối chặng). **`dryRun: true`** = kiểm tra hết thông tin và trả về tổng tiền chính xác mà chưa đặt; khách đồng ý thì gọi lại không có `dryRun` để xác nhận + xuất vé ngay |
| `get_booking` | Xem đặt chỗ (mã đặt chỗ + họ tên đầy đủ của một hành khách) |
| `cancel_booking` | Huỷ (sau khi khách xác nhận), tính tiền hoàn theo điều kiện vé |

Server gửi kèm `instructions` hướng dẫn agent hỏi khách theo đúng trình tự đặt vé thật. Kết quả luôn là JSON (dạng text):

- Thành công: `{ "success": true, ..., "paging": 1, "total_page": 1 }`. `list_airports` và `search_flights` có thêm `today` (ngày hôm nay ở Việt Nam) để agent hiểu "ngày mai", "thứ sáu tới".
- Lỗi nghiệp vụ: `isError: true` và `{ "success": false, "error": { "error_code", "error_message", "retryable", "original_provider_error" }, "details"? }`, ví dụ `SOLD_OUT`, `SEAT_TAKEN`, `PASSENGER_TYPE_MISMATCH`, `INVALID_TITLE`, `DOCUMENT_REQUIRED`. Không tìm thấy chuyến bay hoặc đặt chỗ đều là `NOT_FOUND`.
- Sai tham số (thiếu field, sai định dạng ngày): lỗi JSON-RPC `-32602`. Sai tên tool: `-32601`. Tool không chạy.

API web `/api` và `/admin/api` giữ nguyên định dạng lỗi cũ (`{ "error": { "code", "message", "details"? } }`).

Giờ bay là giờ địa phương của sân bay, có múi giờ (`2027-01-12T08:15:00+07:00`). Các mốc như `createdAt` là UTC.

## Luồng điển hình (agent)

```
Khách: "Tôi muốn bay Hà Nội đi Sài Gòn ngày 12/1, 2 người lớn"
search_flights {origin:"Hà Nội", destination:"Sài Gòn", departureDate:"2027-01-12", adults:2}
  → danh sách đánh số: mã chuyến, hãng, giờ, hạng vé, giá
Khách chọn bằng số thứ tự hoặc mã chuyến + hạng vé ("VN214, STANDARD") → agent dùng flightId đầy đủ của chuyến đó.
Agent hỏi muốn chọn ghế không (get_seat_map), có cần hành lý ký gửi thêm không (giá trong get_flight);
  rồi hỏi từng hành khách: danh xưng, họ tên như trên giấy tờ, ngày sinh,
  giấy tờ (nội địa: số CCCD; quốc tế: số hộ chiếu);
  rồi hỏi người liên hệ: SĐT (bắt buộc), tên, email (tuỳ chọn).
create_booking {..., dryRun:true}
  → kiểm tra hết, trả về tổng tiền chính xác, chưa đặt gì. Agent đọc lại tóm tắt + tổng tiền, khách đồng ý thì:
create_booking {segments:[{flightId:"VN214-HAN-SGN-20270112", fareCode:"STANDARD"}],
                passengers:[{type:"ADT", title:"MR", name:"Nguyễn Văn An", dateOfBirth:"1990-05-01",
                             document:{type:"NATIONAL_ID", number:"001090012345"}, extraBaggageKg:10, seats:["12A"]}, ...],
                contact:{name:"Nguyen Van An", phone:"0901234567"}, idempotencyKey:"..."}
  → status CONFIRMED, pnr "K7M2QX", mỗi hành khách có ticketNumber, price.total
get_booking / cancel_booking {pnr, name:"Nguyen Van An"}
```

## Dữ liệu giả hoạt động thế nào

- **Chuyến bay sinh tất định** từ (chặng, ngày): cùng chặng + ngày luôn ra cùng chuyến, cùng giờ, cùng ghế đã có người. `flightId` = `số hiệu-đi-đến-ngày` (vd `VN214-HAN-SGN-20270112`). Ngoài ra admin có thể **thêm chuyến riêng** (lưu trong file dữ liệu); chuyến admin thêm bắt đầu trống ghế, có thể đặt giá cơ bản cố định.
- **Mạng bay**: nội địa luôn qua HAN, SGN hoặc DAD (VII→BMV không có bay thẳng, kết quả rỗng sẽ giải thích); quốc tế từ HAN, SGN, DAD, CXR, PQC, HPH. HAN–SGN dày nhất (~20 chuyến/ngày), chặng lẻ có thể không bay mỗi ngày (kết quả rỗng gợi ý `alternativeDates`).
- **Hãng**: `VN` Vietnam Airlines, `QH` Bamboo Airways (A321, Boeing 787-9 cho chặng xa) và `VJ` Vietjet Air (giá rẻ hơn ~28%, A321). Cả ba bán đủ 3 hạng vé. Đầu số vé: 738, 926, 978.
- **Máy bay**: A321 (2 hàng thương gia + 28 hàng phổ thông), A320neo (180 ghế phổ thông, chỉ khi admin chọn), Boeing 787-9 cho chặng > 2500 km.
- **Giá** = theo khoảng cách × giờ bay (cao điểm sáng/chiều, rẻ đêm) × số ngày đặt trước (≤3 ngày ×1.6, ≥45 ngày ×0.9) × cuối tuần × mùa cao điểm (cuối năm ×1.15, Tết 28/1–14/2/2027 ×1.5, 30/4 ×1.3) × độ đầy chuyến × hệ số loại vé. Chuyến admin thêm có giá cơ bản thì dùng giá đó × hệ số loại vé. Trẻ em 75%, em bé 10%. Thuế: VAT 10% + phí sân bay (nội địa 100.000, quốc tế 450.000).
- **Hạng vé** (3 hạng):

  | Mã | Khoang | Xách tay | Ký gửi | Hoàn vé | Phí đổi | Chọn ghế | Hệ số giá |
  |---|---|---|---|---|---|---|---|
  | `ECO` | Phổ thông | 7 kg | không có | Không (chỉ trả thuế, phí) | 500.000 | Mất phí | ×1 |
  | `STANDARD` | Phổ thông | 10 kg | 20 kg | Có, phí 300.000 | 200.000 | Ghế thường miễn phí | ×1,3 |
  | `BUSINESS` | Thương gia | 14 kg | 40 kg | Có, miễn phí | 0 | Miễn phí | ×2,8 |

  `ECO` đóng bán khi khoang phổ thông gần đầy (>90%). Máy bay không có khoang thương gia (A320neo) thì không bán `BUSINESS`.
- **Hành lý thêm**: gói 10/15/20/30/40 kg mỗi khách mỗi chặng (150.000–450.000, quốc tế ×2).
- **Hành khách**: loại phải khớp tuổi vào ngày bay đầu (ADT ≥12, CHD 2–11, INF <2), danh xưng khớp loại (người lớn MR/MRS/MS, trẻ em/em bé MSTR/MISS), em bé không nhiều hơn người lớn, tối đa 9 ghế. Họ tên là **một trường `name`** (họ trước, như trên giấy tờ), tự bỏ dấu, viết hoa ("Nguyễn Văn An" → `NGUYEN VAN AN`). Tra cứu / huỷ cần mã đặt chỗ + họ tên đầy đủ của một hành khách (không phân biệt hoa thường, dấu). Vé lưu theo định dạng cũ (họ, tên tách riêng) bị bỏ khi khởi động. **Giấy tờ bắt buộc với mọi hành khách** (cả trẻ em, em bé; web và MCP như nhau): nội địa CCCD (9–12 số) hoặc hộ chiếu, quốc tế bắt buộc hộ chiếu (ngày hết hạn tuỳ chọn; nếu có thì phải còn ≥ 6 tháng sau ngày bay cuối).
- **Hoàn tiền khi huỷ**: vé hoàn được = giá vé − phí hoàn; vé không hoàn = chỉ trả thuế + phí sân bay; chặng đã bay = 0; phí ghế, hành lý không hoàn.
- Đặt chỗ, chọn ghế, mua hành lý đóng 45 phút trước giờ bay. Trạng thái chuyến tính theo giờ thật.

## Cấu trúc code

```
src/data.ts      dữ liệu tham chiếu: sân bay, hãng, loại vé, máy bay, phí ghế/hành lý, mùa cao điểm
src/flights.ts   sinh lịch bay tất định + dựng chuyến admin thêm
src/service.ts   nghiệp vụ: tìm, giá, ghế, đặt chỗ, hành lý, huỷ, chuyến admin, lưu file
src/schemas.ts   zod schema dùng chung (input đặt vé) cho MCP và API khách
src/tools/       khai báo 7 tool MCP (mô tả, schema, gọi nghiệp vụ, đóng gói kết quả)
src/bind/        ghép tool với contract/tools.json và registry_docs/, kiểm tra khớp khi khởi động
src/errors/      mã lỗi và khung lỗi theo chuẩn Weaver
src/transport/   MCP qua HTTP: /register, /mcp, session
src/server.ts    MCP qua SDK cho stdio + instructions cho agent
src/web.ts       API khách /api (tìm, sơ đồ ghế, đặt vé, tra cứu)
src/admin.ts     API quản trị /admin/api, Basic auth
src/app.ts       ghép Express: trang web /, /api, /admin/api, /register, /mcp, /health
src/http.ts      đọc biến môi trường, chạy app.ts
src/stdio.ts     MCP qua stdio
public/          trang web (index.html + app.js, Tailwind CDN), openapi.yaml + docs/ (tài liệu API khách hàng)
contract/        tên tool, mã lỗi, ví dụ request theo chuẩn Weaver
registry_docs/   hướng dẫn từng tool cho agent
scripts/         kiểm tra chuẩn Weaver
test/            node:test qua tsx
```

Muốn thêm sân bay/hãng/loại vé: sửa `src/data.ts`. Muốn thêm tool: thêm hàm trong `BookingService`, khai báo trong `TOOLS` ở `src/tools/index.ts`, thêm tên vào `contract/tools.json`, mã lỗi mới vào `contract/error-codes.json`, viết `registry_docs/<tool>.md` theo `registry_docs/_template.md`, rồi chạy `npm test` và `check_contract.py --publish`.
