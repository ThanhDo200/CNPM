# Hubly — Smart E-Mobility Hub

MVP cho hệ thống di chuyển điện tại khu đô thị ĐHQG-HCM. Monorepo gồm giao diện web/mobile, API Node.js, PostgreSQL, MQTT broker nội bộ và IoT simulator.

## Cấu trúc

```text
backend/
  src/controllers/     API xác thực, đặt chỗ, ví demo, điều phối và sự cố
  src/services/        Giao dịch nghiệp vụ, Haversine và Dijkstra
  src/db/              Kết nối PostgreSQL và đồng bộ schema
  src/iot/              MQTT client
database/init/          Schema thống nhất (schema.sql) và dữ liệu Hub/xe mẫu
infrastructure/         Nginx reverse proxy, Mosquitto
iot-simulator/          Xe ảo gửi GPS và pin qua MQTT
mobile-app/             Màn hình Sinh viên
admin-web/              Màn hình Vận hành demo
shared/                 API client, trạng thái và giao diện dùng chung
docker-compose.yml      Khởi chạy toàn bộ dịch vụ
```

## Khởi chạy hệ thống bằng Docker

Cần Docker Desktop với Docker Compose. Đảm bảo file `.env` có cấu hình cơ sở dữ liệu và tài khoản Operator (`BOOTSTRAP_OPERATOR_EMAIL`, `BOOTSTRAP_OPERATOR_PASSWORD`).

Khởi chạy frontend, API, database, MQTT và simulator:

```powershell
docker compose up --build -d
```

Mở `http://localhost:8080`. Sinh viên tạo tài khoản ở màn hình đăng nhập; mật khẩu cần tối thiểu 10 ký tự.

Dừng các container, giữ nguyên dữ liệu PostgreSQL:

```powershell
docker compose down
```

Muốn xóa toàn bộ tài khoản và dữ liệu để tạo lại từ đầu:

```powershell
docker compose down --volumes
```

## Đăng nhập và lưu dữ liệu

- Tài khoản lưu trong PostgreSQL; mật khẩu được băm bằng bcrypt, không lưu dạng rõ.
- Email được so khớp phân biệt hoa/thường; `User@example.com` và `user@example.com` là hai địa chỉ đăng nhập khác nhau.
- Phiên đăng nhập được lưu phía máy chủ trong PostgreSQL và trình duyệt giữ session cookie `HttpOnly`, `SameSite=Lax`; không lưu token đăng nhập trong `localStorage`.
- Tài khoản đăng ký có vai trò Sinh viên. Tài khoản operator chỉ được tạo nếu đặt `BOOTSTRAP_OPERATOR_EMAIL` và `BOOTSTRAP_OPERATOR_PASSWORD`; mặc định không tạo operator mẫu.
- API nghiệp vụ sinh viên: `/api/reservations`, `/api/trips`, `/api/wallet/demo-top-ups`, `/api/wallet/transactions`, `/api/incidents`.
- API vận hành (chỉ role operator): `/api/operator/incidents`, `/api/operator/dispatches`.
- Các thay đổi đặt chỗ, chuyến đi, điểm uy tín, sự cố và điều phối được kiểm tra quyền, lưu trong PostgreSQL và thực hiện bằng transaction để tránh giữ trùng xe/slot.

### Đặt xe, ví demo, sự cố và điều phối

- Đặt xe/ô đỗ/trụ sạc giữ tài nguyên theo khoảng cách Dijkstra từ vị trí gần nhất người dùng đã chia sẻ đến Hub, ước tính tốc độ 5 km/h và làm tròn lên phút kế tiếp; thời gian được giới hạn từ 10 đến 60 phút (theo UC01 & NFR-POL-02). Chỉ cho phép mượn xe dùng chung có trạng thái sẵn sàng và pin `> 50%`, đồng thời giữ kèm 1 ô đỗ tại Hub đích. Hệ thống lưu mã đặt, tự giải phóng khi hủy/hết hạn (nếu hết hạn giữ chỗ mà không đến nhận sẽ trừ 20 điểm uy tín theo NIFR-04). Bắt đầu chuyến chuyển xe sang trạng thái đang sử dụng; kết thúc chuyến đúng hạn trả xe về Hub đích và cộng 2 điểm uy tín (không vượt 100).
- Trang **Tài khoản → Nạp điểm demo** cho nhập số tiền từ 1.000đ đến 200.000.000đ. Công thức `0,5 điểm / 1.000đ`, tối đa 100 điểm. Backend tạo mã tham chiếu `DEMO-...` và lưu giao dịch/lịch sử. Đây chỉ là mô phỏng: không trừ ví, không gọi ngân hàng và không thu tiền thật.
- **Báo sự cố (UC08)** tạo bản ghi trên máy chủ, tự động tìm và tạm khóa 1 ô trống tại Hub gần nhất, đổi trạng thái phương tiện sang đang hỏng (`maintenance`) và điều hướng xe về trạm. Operator có thể chuyển sang đang xử lý/đã xử lý (tự động khôi phục trạng thái phương tiện sau khi sửa xong).
- **Điều phối (UC05 & NIFR-06)** tự động nhận diện lệch pha mạng lưới (`> 80%` dư xe vs `< 20%` thiếu xe) để tạo đề xuất `proposed` cân bằng về ngưỡng `40%–60%`. Operator có thể duyệt, từ chối đề xuất hoặc tạo lệnh mới `DSP-...`, khóa xe tại Hub nguồn kèm chỗ đỗ tại Hub đích, rồi xác nhận xe đến nơi để hoàn tất. Môi trường **What-if Sandbox (UC06)** sao chép hiện trạng sang bộ nhớ cô lập và cho phép chuyển khuyến nghị sang luồng Điều phối thực để xác thực lại (revalidate).
- Điểm uy tín khởi tạo là 100. Toàn bộ schema và dữ liệu Hub/xe mẫu được định nghĩa thống nhất tại `database/init/schema.sql`.

## Lấy vị trí và tìm Hub

Khi người dùng bấm **Dùng vị trí của tôi** hoặc **Dẫn đường từ vị trí của tôi**, trình duyệt gọi `navigator.geolocation.getCurrentPosition()` và yêu cầu cấp quyền. Ứng dụng không theo dõi nền. Nếu người dùng đồng ý, backend lưu vị trí mới nhất theo tài khoản trong `user_locations`; nút **Xóa vị trí đã chia sẻ** xóa bản ghi đó.

Màn hình **Các Hub** và dashboard **Vận hành** hiển thị bản đồ Leaflet với tile OpenStreetMap. Khi yêu cầu dẫn đường, backend chạy Dijkstra trên đồ thị đường xe đạp OpenStreetMap được đóng gói tại `backend/src/data/campus-road-graph.json`; đường đi được vẽ lên bản đồ. Đồ thị là snapshot cho vùng ĐHQG-HCM trong bbox `10.870,106.790`–`10.890,106.812`; khoảng cách cạnh lấy từ tọa độ OSM. Bảng seed `hub_connections` là dữ liệu cũ, không còn được dùng để tính tuyến. Dữ liệu có thể cũ và không phản ánh giao thông, công trình, hay hạn chế mới ngoài thực tế. Bản đồ nền cần Internet; tile được tải từ máy chủ OpenStreetMap và có thể chịu chính sách sử dụng/giới hạn của họ. Tọa độ GPS gửi tới backend để tính tuyến; chỉ vùng bản đồ đang xem (không gửi tọa độ GPS) được yêu cầu khi tải tile. Ghi công: © OpenStreetMap contributors, giấy phép ODbL-1.0.

Cả chức năng **Gợi ý Hub gần nhất** lẫn **Dẫn đường** đều sử dụng thuật toán **Dijkstra** trên mạng lưới đường thực tế OpenStreetMap để xếp hạng theo quãng đường di chuyển ngắn nhất (chỉ fallback sang Haversine khi tọa độ người dùng nằm ngoài phạm vi bản đồ nội khu ĐHQG-HCM). Có thể tái tạo đồ thị từ OSM XML bằng `database/tools/build_osm_road_graph.py`.

## IoT simulator

Simulator gửi tọa độ và pin của các xe `EB-101` đến `EB-104` mỗi 10 giây vào topic `hubly/telemetry/<vehicleId>`. Backend nhận MQTT, kiểm tra dữ liệu, cập nhật trạng thái xe và ghi lịch sử vào PostgreSQL. Thời gian tiêu hao 1% pin của mỗi xe tỷ lệ thuận với dung lượng pin `batteryCapacityKwh` (từ 4 đến 8 phút / 1% pin tương ứng với dung lượng `0,5–1,0 kWh`). Broker Mosquitto chỉ nằm trong mạng Docker; không mở cổng MQTT ra Internet.

Khi xe đang trong chuyến đi có pin dưới 20%, trạng thái sinh viên tự tìm Hub gần nhất còn trụ sạc theo vị trí GPS mới nhất của xe và tính tuyến Dijkstra trên mạng đường OSM. Ứng dụng đang mở sẽ hiện cảnh báo và thông báo, kèm nút mở bản đồ dẫn đường. Nếu không có trụ trống hoặc không tính được tuyến trong dữ liệu bản đồ, ứng dụng báo rõ trạng thái đó. Thiết bị thật cần gửi telemetry GPS/pin định kỳ mỗi 10 giây để có cảnh báo cập nhật.

### Đăng ký xe IoT cá nhân và sạc thông minh

- Sinh viên mở **Tài khoản → Phương tiện IoT** và chỉ cần nhập tên xe; không phải gắn xe với Hub khi đăng ký, có thể đỗ ở bất kỳ đâu. Hệ thống cấp mã thiết bị `HV-...` và token cấu hình chỉ hiển thị một lần; database chỉ lưu SHA-256 của token. Hãy lưu token an toàn vào thiết bị, không đưa token vào mã nguồn công khai.
- Thiết bị gửi `POST /api/iot/vehicles/{deviceId}/telemetry` với `Authorization: Bearer <deviceToken>` và JSON gồm `latitude`, `longitude`, `battery` (0–100). API giới hạn tần suất gửi; HTTPS được yêu cầu khi truy cập qua Internet.
- Chỉ cần thiết bị gửi GPS ít nhất một lần, sinh viên có thể yêu cầu sạc xe cá nhân trong **Tài khoản**; hệ thống chọn Hub sạc gần nhất còn trụ theo vị trí GPS mới nhất. Nếu mọi trụ đang bận, yêu cầu chờ tại Hub gần nhất; xe cá nhân luôn được sạc đến 100%. Xe dùng chung có thể yêu cầu sạc khi kết thúc chuyến tại Hub đích; yêu cầu này được ưu tiên và xếp hàng tối đa 4 giờ.
- Hệ thống không ngắt phiên đang sạc để đổi thứ tự. Yêu cầu khẩn được ưu tiên; khi tỷ lệ xe sẵn sàng tại Hub dưới 20%, xe dùng chung được xếp theo thời gian ngắn nhất đến ngưỡng 20% và chỉ sạc đến ngưỡng đó. Ở Hub bình thường, xe dùng chung có pin thấp hơn được ưu tiên và sạc đến 100%. FIFO phân định khi mức ưu tiên bằng nhau.
- Simulator nhận lệnh qua `hubly/charging/command/start/<sessionId>` và gửi tiến độ qua `hubly/charging/telemetry/<sessionId>`. Mỗi trụ mô phỏng công suất 0,5–1 kW, hiệu suất 60–90%; dung lượng pin xe mô phỏng 0,5–1 kWh. Pin tăng theo công suất × hiệu suất × thời gian, đến mục tiêu thì phiên tự kết thúc và trụ được giải phóng.
- Khi sạc xong, trạng thái và lời nhắc đến nhận xe xuất hiện trong **Tài khoản**; nếu ứng dụng đang mở, giao diện cũng báo bằng thông báo ngắn. Simulator mặc định dùng broker nội bộ Docker.
