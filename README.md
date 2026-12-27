# R-file

R-file là ứng dụng quản lý tệp cục bộ và lưu trữ đám mây, phát triển từ [RClone Manager](https://github.com/Zarestia-Dev/rclone-manager) tại commit `4284f5a`.

## Cập nhật R-file

Từ 0.3.13, R-file kiểm tra bản ổn định mới nhất trên GitHub khi mở và mỗi 6 giờ nếu bật kiểm tra tự động. Bạn cũng có thể chọn **Kiểm tra cập nhật** trong menu góc trên bên phải. Chỉ khi bạn chọn **Cập nhật ngay**, ứng dụng mới tải gói tương ứng, kiểm tra kích thước và SHA-256. Windows tự chạy bộ cài và mở lại ứng dụng. Ubuntu và Android chuyển sang trình cài đặt của hệ thống để bạn xác nhận.

### Cài thủ công trên Windows

Chạy bộ cài EXE của phiên bản mới. Hãy để các lượt gửi, nhận hoặc sao chép tệp hoàn tất trước khi cập nhật. Bộ cài yêu cầu R-file đóng, chờ tối đa 30 giây để các tiến trình dừng rồi cài đè vào thư mục ứng dụng. Cấu hình và các thư mục đồng bộ được giữ nguyên. Nếu vẫn có tệp bị khóa, chọn **Thử lại** sau khi ứng dụng đã thoát. Mở lại R-file để tiếp tục đồng bộ.

## Tính năng

- Duyệt thư mục bằng cây điều hướng và nhiều tab, tìm tệp trên máy hoặc trên đám mây.
- Sao chép, di chuyển, đổi tên, nén, giải nén và đánh dấu sao.
- Gửi và nhận tệp nội bộ ngay trong R-file trên Windows, Ubuntu và Android ARM64. Hai thiết bị cần ở cùng mạng nội bộ và cho phép tìm nhau qua multicast.
  1. Mở R-file trên cả hai thiết bị. Từ 0.3.14, khi ứng dụng mở và đã mở khóa, máy tự chờ nhận. Biểu tượng **Nhận tệp nội bộ** cho biết tên máy và IP. Chọn **Đổi tên** để đặt tên hiển thị cho các thiết bị cùng mạng. Trên Android, cấp quyền quản lý tệp khi được hỏi.
  2. Trên máy gửi, chọn tệp hoặc thư mục cục bộ, bấm **Chia sẻ** và chọn máy trong **Thiết bị lân cận**. Trên máy nhận, chọn **Chấp nhận** hoặc **Từ chối** khi có yêu cầu.
  3. Từ bản 0.3.18, nếu đặt PIN, hãy cập nhật cả hai máy và báo PIN cho người nhận qua kênh riêng. Người nhận nhập đúng PIN rồi bấm **Chấp nhận**. Nếu nhập sai, người gửi cần gửi lại.
  4. Nếu không thấy thiết bị, nhập địa chỉ IPv4 hiện trên màn hình nhận vào ô **IP máy nhận** rồi chọn **Tìm theo IP**. Hai máy phải liên lạc được với nhau qua UDP 53317 và cổng HTTPS của phiên nhận.
  5. Kiểm tra thiết bị gửi và danh sách tệp, rồi nhấn **Chấp nhận**. Mỗi lượt nhận có thư mục riêng trong `Downloads/R-file` (Android dùng `Download/R-file`). Đóng hộp thoại khi chưa xác nhận sẽ từ chối yêu cầu. Sau mỗi lượt, R-file tự chờ lượt tiếp theo. Thoát ứng dụng để dừng chờ nhận.
- Để chia sẻ qua Internet, chọn **Tạo link**. Máy gửi cần duy trì ứng dụng và kết nối mạng khi phục vụ liên kết.
- Ghép hai máy bằng mã để đồng bộ các mục đã chọn qua Syncthing. Trên Windows và Ubuntu, chọn trước thư mục đích hoặc các tệp cùng tên và cùng nội dung rồi nhập mã. Nếu chưa chọn và chưa ghép, R-file sẽ hỏi nơi lưu. Thao tác xóa có thể lan sang máy còn lại, hãy thử với dữ liệu riêng trước.

## Mã nguồn

| Thư mục           | Nội dung                                                        |
| ----------------- | --------------------------------------------------------------- |
| `src/`            | Giao diện Angular                                               |
| `desktop-tree/`   | Tích hợp Electron, đồng bộ, chia sẻ và đóng gói Windows, Ubuntu |
| `backend/`        | Rust, Tauri, máy chủ và Android                                 |
| `resources/i18n/` | Bản dịch giao diện                                              |

## Phát triển

Dùng Node.js 24 và npm tại thư mục gốc. Cài Rust và các công cụ theo nền tảng nếu xây dựng phần backend.

```sh
npm ci
npm run build
npm run audit:i18n
node --test desktop-tree/*.spec.mjs
```

Đặt biến môi trường `RFILE_TEST_SYNCTHING` đến tệp thực thi Syncthing để chạy kiểm thử tích hợp với hai tiến trình riêng. Biến `RFILE_TEST_WAN=1` bật thử ghép qua Internet khi có cloudflared.

Kho chứa mã nguồn. Các gói chạy Electron, máy chủ đã biên dịch và công cụ bên thứ ba cần được chuẩn bị riêng trong `Bo-cai/Windows-x64/RCloneTree` hoặc `Bo-cai/Ubuntu-x64/RCloneTree`. Xem [hướng dẫn desktop](desktop-tree/README.txt). Sau khi chuẩn bị runtime và giao diện, dùng `node desktop-tree/build-deb.mjs` để tạo DEB trong `dist/debian`. Windows sử dụng `desktop-tree/build-windows-installer.ps1` với NSIS.

Các định danh cài đặt, thư mục cấu hình và một số tên tệp cũ được giữ để tương thích. Bản Android có tích hợp riêng và cần được kiểm thử trên thiết bị thật.

## GitHub Actions

[R-file release](https://github.com/jehjery/R-file/actions/workflows/rfile.yml) chạy khi đẩy thay đổi `package.json` lên `main`. Khi tăng phiên bản ổn định X.Y.Z, quy trình sẽ kiểm thử, đóng gói và phát hành cả ba bộ cài cùng SHA256SUMS.txt tại [Releases](https://github.com/jehjery/R-file/releases). Nếu một nền tảng lỗi, quy trình dừng trước khi phát hành.

Để tăng phiên bản sau khi đã lưu các thay đổi vào Git, chạy trên nhánh `main` với thư mục làm việc sạch.

```sh
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "Bump R-file version"
git push origin main
```

Để chạy thử, chọn **Actions → R-file release → Run workflow → main** và bỏ chọn `publish`. Chỉ bật `publish` để phát hành phiên bản hiện tại nếu chưa có tag tương ứng. Không ghi đè các phiên bản đã phát hành.

- Windows x64 dùng NSIS, chưa ký Authenticode. Ubuntu amd64 dùng DEB. Android ARM64 dùng khóa riêng trong GitHub Secrets `RFILE_KEYSTORE` và `RFILE_KEY_PASSWORD`. Giữ bản sao an toàn của khóa và mật khẩu để ký các lần cập nhật sau.
- Giao diện, tích hợp desktop và ứng dụng Tauri Android được dựng từ mã nguồn. Các thành phần nền gồm máy chủ desktop đã biên dịch, Electron và công cụ đi kèm được lấy từ bản phụ thuộc `runtime-1` sau khi đối chiếu SHA-256. Khi thay đổi máy chủ hoặc các thư viện này, cần dựng lại gói nền, cập nhật `scripts/rfile-runtime.sh` và `desktop-tree/runtime.sha256`.
- Các quy trình của dự án gốc nằm trong `.github/upstream-workflows/` và không chạy.

## Giấy phép

Xem [GPL v3](LICENSE), [danh sách đóng góp](CONTRIBUTORS.md) và [tài liệu dự án gốc](README.upstream.md).
