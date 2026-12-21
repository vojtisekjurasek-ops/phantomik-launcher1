# Phantomíkův launcher

Jednoduchý Minecraft launcher inspirovaný Modrinth App (Electron).

## Spuštění

1. Nainstaluj [Node.js](https://nodejs.org) (verze 18 nebo novější).
2. Windows: dvojklik na `start.bat`. Linux/macOS: `./start.sh`.
   (Při prvním spuštění se samo stáhnou závislosti.)

## Co umí

- **Instance** – více oddělených instancí (verze MC + loader), vlastní složka, mody i světy zvlášť.
- **Spuštění hry** – stáhne hru, knihovny i správnou verzi Javy (Adoptium) a spustí Minecraft.
- **Loadery** – Vanilla, Fabric, Quilt.
- **Mody** – vyhledávání a instalace z Modrinthu (včetně povinných závislostí, např. Fabric API),
  přidání vlastního `.jar`, zapnutí/vypnutí a odebrání modů. Totéž pro resource packy a shadery.
- **Skiny** – knihovna skinů (nahrání PNG, import podle nicku), náhled, Classic/Slim a změna skinu
  na tvém Microsoft účtu jedním kliknutím.
- **Účty** – přihlášení přes Microsoft, nebo offline nick.
- **Nastavení** – paměť RAM a vlastní cesta k Javě.

## Poznámky

- Změna skinu a online servery vyžadují Microsoft účet, který vlastní Minecraft Java Edition.
- Forge a NeoForge zatím nejsou podporované.
- Data launcheru jsou ve složce uživatelských dat aplikace (`%APPDATA%/PhantomikLauncher`,
  `~/.config/PhantomikLauncher`, `~/Library/Application Support/PhantomikLauncher`).
- Na některých Linuxech Electron potřebuje `--no-sandbox`; skript `start.sh` to řeší.
