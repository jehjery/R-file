R-file
Windows x64 — Mở R-File-Windows-x64-Setup.exe và làm theo bộ cài. R-file xuất hiện trong Start, Desktop và Cài đặt → Ứng dụng → Ứng dụng đã cài đặt. Cấu hình và dữ liệu đồng bộ được giữ khi gỡ cài đặt.
Đồng bộ nhiều máy — Bộ cài Windows x64 và Ubuntu x64 có sẵn Syncthing. Tạo mã ở một máy và nhập mã ở máy kia trong 5 phút khi hai máy cùng mạng. Chọn tệp hoặc thư mục cục bộ trước khi tạo mã để máy nhận tự tải khi kích hoạt. Thư mục của cặp máy tiếp tục đồng bộ hai chiều. R-file chạy Syncthing khi ghép máy hoặc khi mở R-file với cặp máy đã lưu.
LocalSend — Windows và Ubuntu gửi trực tiếp qua giao thức LocalSend v2. Mở LocalSend trên thiết bị nhận cùng mạng. Trong Chia sẻ, chọn Gửi bằng LocalSend rồi chọn thiết bị nhận.
Chia sẻ nhiều mục — Chọn từ 2 đến 100 tệp và thư mục cục bộ, bấm chuột phải và chọn Chia sẻ. Một liên kết hiển thị các tệp để tải, kể cả tệp trong thư mục đã chọn. Giới hạn 5.000 mục trong danh sách. Liên kết tượng trưng không được đưa vào danh sách.
Xóa thư mục trống — Nhấn chuột phải vào một thư mục hoặc vùng trống bên trong thư mục con. Xem kỹ tên trước khi xác nhận. Thư mục gốc được giữ lại.
Ubuntu x64 — Mở R-File-Ubuntu-x64.deb bằng công cụ cài ứng dụng hoặc chạy sudo apt install ./R-File-Ubuntu-x64.deb. R-file xuất hiện trong danh sách ứng dụng.
Tab — Nhấn nút + trên thanh phía trên thanh địa chỉ hoặc Ctrl+T để mở một tab ở vị trí hiện tại. Chọn tab để chuyển thư mục và nhấn × để đóng.
Tìm kiếm — Nhấn một lần để chọn kết quả, nhấn đúp để mở. Sau khi mở thư mục chứa, dùng Quay lại kết quả để trở về danh sách.
Android ARM64 — Mở R-File-Android-arm64.apk trong ứng dụng Tệp. Từ 0.3.9, APK dùng khóa phát hành mới. Sao lưu dữ liệu và cấu hình trước khi gỡ bản thử nghiệm cũ nếu Android từ chối cập nhật. Dùng tài khoản Cloud của bạn để truy cập dữ liệu. Chưa kiểm thử trên điện thoại thật.
Mã nguồn — Frontend trong src, backend trong backend, phần tích hợp desktop trong desktop-tree. Các gói desktop dùng Electron và máy chủ đã biên dịch sẵn. Cấu hình tài khoản không đi kèm.
Phát hành lại — Xác thực bộ cài mới trong một thư mục tạm rồi dùng desktop-tree/publish-installers.ps1 -StagingDirectory để thay các gói Windows EXE, Ubuntu DEB và Android APK trong Bo-cai. Giữ tên tệp tải xuống cố định và tăng phiên bản bên trong gói DEB.
