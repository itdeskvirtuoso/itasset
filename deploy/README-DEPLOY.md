# IT Asset Manager - Ubuntu server deployment

## Kya ban raha hai

```
Browser  ->  http://<SERVER-IP>/        (nginx, port 80)
                 |
                 +-> 127.0.0.1:5000     (Node/Express, systemd service "itasset")
                       |
                       +-> MongoDB Atlas (cloud)
```

Frontend aur API ek hi origin pe hain (Express khud `frontend/` serve karta hai),
isliye frontend me koi IP hardcode karne ki zaroorat **nahi** hai -- `main.js` /
`auth.js` localhost ke alawa automatically relative `/api` use karte hain.

## IP kaunsa use karna hai

| Case | App URL | Notes |
|---|---|---|
| Office LAN server | `http://<server ki LAN IP>/` | Server pe `hostname -I` chalao. Router me us MAC ke liye **DHCP reservation / static IP** lagao, warna IP badal jayegi |
| Cloud VPS | `http://<public IP>/` | Provider firewall me port 80 + 22 kholo |

MongoDB Atlas -> Network Access me server ki **public** IP (`curl -s ifconfig.me`)
allowlist me add karni hogi, warna DB connect nahi hoga.

## Steps

1. **Code bhejo** (Windows, project root se):
   `.\deploy\push-to-server.ps1 -Server ubuntu@<IP>`
2. **.env banao** server pe `/opt/itasset/backend/.env` (local wali values,
   `CORS_ORIGINS=http://<IP>`, `PORT=5000`). `chmod 600`.
3. **Setup chalao** (sirf pehli baar):
   `sudo bash /opt/itasset/deploy/setup-ubuntu.sh`
4. Browser me `http://<IP>/` kholo.

## Rozmarra ke commands

| Kaam | Command |
|---|---|
| Logs dekho | `journalctl -u itasset -f` |
| Restart | `sudo systemctl restart itasset` |
| Status | `systemctl status itasset` |
| API health | `curl http://localhost:5000/api/health` |
| Code update | Windows se `push-to-server.ps1` dobara chalao |

## Baad me (optional)
- Domain + HTTPS: `sudo apt install certbot python3-certbot-nginx && sudo certbot --nginx`
- `ADMIN_INITIAL_PASSWORD` pehle login ke baad `.env` se hata do.
