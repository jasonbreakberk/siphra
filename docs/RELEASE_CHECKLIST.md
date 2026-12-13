# Siphra v1.0.0 — Standalone GitHub Publish & Release Checklist

Bu rehber, `projects/siphra` klasörünü kendi bağımsız GitHub deposuna (`siphra`) yayınlamak, **v1.0.0** sürümünü oluşturmak ve GitHub Pages üzerinden iniş sayfasını (`docs/site/`) açmak için hazırlanmıştır.

> **Önemli:** Büyük ikili dosyalar (`Siphra.exe`, `node/node.exe`, `bin/ffmpeg.exe`, `bin/ffprobe.exe`, `bin/yt-dlp.exe`, `release/*.zip`) `.gitignore` tarafından hariç tutulmuştur. Bu dosyalar Git geçmişine değil, **GitHub Release** varlıklarına (Assets) yüklenir.

---

## 1. Yayın Öncesi Son Kontrol (Yerel)

```powershell
cd c:\Users\harun\Documents\SecondBrain\projects\siphra

# 1) Portable paketi yeniden derle ve SHA-256 doğrula
npm run package

# 2) Masaüstü ve eklenti testlerini doğrula
node test/desktop_release_verify.test.js
node test/extensions_ui_audit.test.js
npm test

# 3) Release dosyalarını kontrol et
Get-ChildItem release\Siphra-Portable-win-x64.*
```

Beklenen çıktı:
- `release/Siphra-Portable-win-x64.zip`
- `release/Siphra-Portable-win-x64.manifest.json`
- `extensions/dist/siphra-firefox-zen.xpi`
- `extensions/dist/siphra-chromium.zip`

---

## 2. Bağımsız Git Deposu Oluşturma (Temiz Kopya ile)

`projects/siphra` klasörü ana SecondBrain deposunun içinde durduğu için, temiz bir klasöre kopyalayıp oradan ilk commit'i oluşturmak en güvenli yoldur (SecondBrain git geçmişine dokunmaz):

```powershell
$TargetDir = "$env:USERPROFILE\dev\siphra"
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

# Kaynak dosyaları (büyük bin/node/data/release zip ve büyük video render'ları hariç) kopyala
robocopy "c:\Users\harun\Documents\SecondBrain\projects\siphra" $TargetDir /E `
  /XD data node native\out native\Siphra.Desktop\bin native\Siphra.Desktop\obj `
      native\Siphra.Desktop.Tests\bin native\Siphra.Desktop.Tests\obj release\staging `
      marketing\assets\overlays marketing\assets\previews `
  /XF Siphra.exe VoltDM.exe *.zip *.mov *.mp4 *.log *.lock codex_helper.js .amo-upload-uuid `
      ffmpeg.exe ffprobe.exe yt-dlp yt-dlp.exe WebView2Loader.dll

# Sadece paketli tarayıcı eklentilerini ve release manifest'i geri kopyala (küçük dosyalar)
New-Item -ItemType Directory -Path "$TargetDir\extensions\dist" -Force | Out-Null
Copy-Item "c:\Users\harun\Documents\SecondBrain\projects\siphra\extensions\dist\siphra-*" "$TargetDir\extensions\dist\" -Force
New-Item -ItemType Directory -Path "$TargetDir\release" -Force | Out-Null
Copy-Item "c:\Users\harun\Documents\SecondBrain\projects\siphra\release\Siphra-Portable-win-x64.manifest.json" "$TargetDir\release\" -Force

cd $TargetDir
git init -b main
git status --short
```

Büyük dosya (`> 50 MB`) sızmadığını doğrulayın:
```powershell
git add -A
git status --short
# Boyut kontrolü (10 MB üstü dosya olmamalı):
Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch '\\\.git\\' -and $_.Length -gt 10MB }
```

İlk commit'i oluşturun:
```powershell
git commit -m "Release Siphra v1.0.0"
git tag -a v1.0.0 -m "Siphra v1.0.0 — Initial public release"
```

---

## 3. GitHub Deposunu Açma ve Push (Onayınızla Çalıştırın)

GitHub CLI (`gh`) kuruluysa:
```powershell
gh auth status
gh repo create siphra --public --source=. --remote=origin --description "Modern Windows download accelerator & video sniffer for Zen Browser and Chromium"
git push -u origin main
git push origin v1.0.0
```

Alternatif olarak GitHub web arayüzünden boş `siphra` reposu açıp:
```powershell
git remote add origin https://github.com/<GITHUB_KULLANICI_ADIN>/siphra.git
git push -u origin main
git push origin v1.0.0
```

---

## 4. GitHub Release v1.0.0 Oluşturma ve Varlıkları Yükleme

```powershell
$SrcRelease = "c:\Users\harun\Documents\SecondBrain\projects\siphra"

gh release create v1.0.0 `
  "$SrcRelease\release\Siphra-Portable-win-x64.zip" `
  "$SrcRelease\release\Siphra-Portable-win-x64.manifest.json" `
  "$SrcRelease\extensions\dist\siphra-firefox-zen.xpi" `
  "$SrcRelease\extensions\dist\siphra-chromium.zip" `
  --title "Siphra v1.0.0" `
  --notes-file "$SrcRelease\docs\RELEASE_NOTES_v1.0.0.md"
```

*(Kısa sürüm notunu doğrudan `--notes "..."` ile de verebilirsiniz.)*

---

## 5. GitHub Pages (İniş Sayfası + Reels Bio Linki)

1. `docs/site/app.js` içindeki `GITHUB_RELEASE_URL` sabitini gerçek URL ile güncelleyin:
   `https://github.com/<GITHUB_KULLANICI_ADIN>/siphra/releases/latest/download/Siphra-Portable-win-x64.zip`
2. GitHub Repo -> **Settings -> Pages**:
   - **Source:** `Deploy from a branch` (veya GitHub Actions static workflow ile `docs/site/` klasörünü yayınlayın)
   - Branch: `main`, Folder: `/docs` seçilirse sayfa `https://<GITHUB_KULLANICI_ADIN>.github.io/siphra/site/` adresinde yayınlanır (veya `docs/index.html` yönlendirmesi / Actions workflow ile doğrudan kök URL `https://<GITHUB_KULLANICI_ADIN>.github.io/siphra/`).
3. Yayınlanan linki telefon tarayıcısında açıp indirme butonunu doğrulayın ve Instagram bio'ya ekleyin.
