# Week3 серверийн үйлчилгээ

- Код: `/home/cloudmn/WebWorks/MW-newyear`
- Веб: `https://37.60.232.193:8889`
- Node.js: `/home/cloudmn/.nvm/versions/node/v22.23.2/bin/node`
- Үйлчилгээ: `/etc/systemd/system/week3.service`
- Nginx: `/etc/nginx/sites-available/week3`
- Орчны тохиргоо: `/etc/week3.env`
- Өгөгдөл: `/var/lib/week3` (кодын хавтсаас тусдаа)

```sh
sudo service week3 start
sudo service week3 stop
sudo service week3 restart
sudo service week3 status
sudo journalctl -u week3 -n 100 --no-pager
```

Кодоо шинэчлээд `sudo service week3 restart` ажиллуулна. Үйлчилгээ эхлэх бүрд frontend-ийг build хийнэ. Dependency өөрчлөгдсөн үед эхлээд:

```sh
cd /home/cloudmn/WebWorks/MW-newyear
corepack pnpm@10.21.0 install --frozen-lockfile
corepack pnpm@10.21.0 typecheck
corepack pnpm@10.21.0 test
sudo service week3 restart
```

Энэ серверийн админ `admin`. Нэвтрэх мэдээллийг хэрэглэгчид чатад өгсөн; сервер дээр ил тексттэй нууц үгийн файл хадгалахгүй. Өгөгдлийн санд зөвхөн нууц үгийн hash хадгална.

Өөр шинэ сервер дээр анхны админыг үүсгэх (нэвтрэх нэр, нэр, нууц үгийг асууна):

```sh
cd /home/cloudmn/WebWorks/MW-newyear
DATA_DIR=/var/lib/week3 node server/accounts.mjs
```

Үүний дараа ажилтан, асуулт, бэлэг, тоглоомын тохиргоог вебийн админ хэсгээс удирдана.

Нөөцлөхдөө үйлчилгээг зогсоогоод `/var/lib/week3` хавтсыг бүхэлд нь хуулж хадгална. SQLite файл болон `letters.key` хамт байх шаардлагатай. Нөөцийг нийтэд нээлттэй веб хавтсанд хадгалахгүй.

Домэйн холбохдоо nginx-ийн `server_name`, сертификат, redirect болон `/etc/week3.env` доторх `APP_ORIGIN`-ийг нэг HTTPS origin болгож өөрчилнө. Дараа нь `sudo nginx -t`, `sudo systemctl reload nginx`, `sudo service week3 restart` ажиллуулна.

IP сертификат нь сервер дээрх бусад HTTPS порттой хамтын сертификат. Автоматаар сунгах `snap.certbot.renew.timer` идэвхтэй, `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh` нь nginx-ийг шинэ сертификатаар reload хийнэ. Сунгалтыг шалгахдаа IP сертификат дэмждэг snap хувилбарыг ашиглана:

```sh
sudo /snap/bin/certbot renew --cert-name 37.60.232.193 --dry-run --no-random-sleep-on-renew
```
