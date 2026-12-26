# R-file

R-file là ứng dụng quản lý tệp cục bộ và lưu trữ đám mây, phát triển từ [RClone Manager](https://github.com/Zarestia-Dev/rclone-manager) tại commit `4284f5a`.

## Tính năng

- Duyệt thư mục bằng cây điều hướng và nhiều tab, tìm tệp trên máy hoặc trên đám mây.
- Sao chép, di chuyển, đổi tên, nén, giải nén và đánh dấu sao.
- Chia sẻ qua LocalSend hoặc tạo liên kết tạm thời. Máy gửi cần duy trì ứng dụng và kết nối mạng khi phục vụ liên kết.
- Ghép hai máy bằng mã để đồng bộ các mục đã chọn qua Syncthing. Chọn thư mục đích khi nhập mã. Thao tác xóa có thể lan sang máy còn lại, hãy thử với dữ liệu riêng trước.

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

Chín quy trình CI và phát hành của dự án gốc được lưu trong `.github/upstream-workflows/`. GitHub Actions chưa chạy các quy trình này. Trước khi kích hoạt, hãy kiểm tra đích phát hành và cấu hình riêng cho R-file.

## Giấy phép

Xem [GPL v3](LICENSE), [danh sách đóng góp](CONTRIBUTORS.md) và [tài liệu dự án gốc](README.upstream.md).
