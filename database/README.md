# CityAuncel database

正式部署新版多教師 / admin / 班級隔離系統時，請使用：

```sql
cityauncel_database_rebuild_multi_teacher_admin_clean.sql
```

這份檔案會直接重建乾淨新版資料庫，不保留舊資料，並建立：

- admin / teacher / student 三層權限
- teacher_classes
- teacher_class_members
- class_game_settings
- 主要學生歷程、AI、彈幕、地圖、卡包、投票紀錄的 class_id 欄位
- 預設 admin 帳號：admin / admin1234
- 預設班級：DEFAULT

正式上線後請立即修改 admin 密碼。

`legacy/` 內是舊版或單表 SQL，僅供回溯參考；新版部署不要使用 legacy 內的 SQL。
