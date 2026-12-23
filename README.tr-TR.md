<div align="center">
  <a href="https://github.com/alvinunreal/oh-my-opencode-slim/stargazers">
    <img src="img/v3-marketplace-2.webp" alt="oh-my-opencode-slim V3 Pazar Yeri" style="border-radius: 10px;">
  </a>
  <h3>✨ oh-my-opencode-slim ✨</h3>

  <p><i>Kodun şafağında altı tanrısal varlık doğdu; her biri kendi zanaatının ölümsüz ustası,<br>kaostan düzen yaratmak ve bir zamanlar imkânsız sanılanı inşa etmek için sizin buyruğunuzu bekliyor.</i></p>

  <p><b>Opencode Çoklu Ajan Paketi</b> · İstediğiniz modelleri karıştırın · Görevleri otomatik devredin</p>
  <p><sub><b>Boring Dystopia Development</b> tarafından</sub></p>
  <p>
    <a href="https://boringdystopia.ai/"><img src="https://img.shields.io/badge/boringdystopia.ai-111111?style=for-the-badge&logo=vercel&logoColor=white" alt="boringdystopia.ai"></a>&nbsp;
    <a href="https://t.me/boringdystopiadevelopment"><img src="https://img.shields.io/badge/Telegram-Join%20channel-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram kanalına katılın"></a>&nbsp;
    <a href="https://ohmyopencodeslim.com/donate"><img src="https://img.shields.io/badge/Animal%20Welfare-Support-3F7D4E?style=for-the-badge" alt="Hayvan refahını destekleyin"></a>&nbsp;
  </p>

  <p>
    <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.zh-TW.md">繁體中文</a> | <a href="README.ja-JP.md">日本語</a> | <a href="README.ko-KR.md">한국어</a> | <a href="README.fa-IR.md">فارسی</a> | <a href="README.ar-EG.md">العربية</a> | <b>Türkçe</b>
  </p>

  <p><sub>✦ ✦ ✦</sub></p>

</div>

> [!TIP]
> **Slim ücretsizdir.** İşinize yarıyorsa hayvan refahını desteklemeyi düşünün.<br>
> [Bölgenizdeki bir yardım kuruluşuna bağış yapın](https://ohmyopencodeslim.com/donate) · [Tüm kuruluşları görün](https://ohmyopencodeslim.com/animals)

## Bu Eklenti Nedir

oh-my-opencode-slim, OpenCode için bir ajan orkestrasyon eklentisidir. Bir kod tabanını keşfedebilen, güncel belgeleri arayabilen, mimariyi inceleyebilen, arayüz işlerini yürütebilen ve kapsamı iyi tanımlanmış uygulama görevlerini tek bir orkestratör yönetiminde çalıştırabilen özelleşmiş ajanlardan oluşan yerleşik bir ekip içerir.

Ana fikir basit: tek bir modeli her işi yapmaya zorlamak yerine eklenti, işin her parçasını en uygun ajana yönlendirir ve **kalite, hız ve maliyet** arasında denge kurar. Orchestrator iş grafiğini planlar, uzmanları arka plan görevleri olarak yollar ve devam etmeden önce sonuçlarını uzlaştırır.

### ✨ Öne Çıkanlar

- Ağır programlama oturumları için **[Deepwork](src/skills/deepwork/SKILL.md)**.
  Büyük projeler aşamalar hâlinde inşa edilir; her aşama arasında bir Oracle incelemesi yapılır.
- **[Pazar Yeri](#marketplace)** yayında ve toplulukla birlikte büyüyor. Bir ajan önerin
  ya da geliştirmeye yardım etmek için
  [oh-my-opencode-marketplace](https://github.com/alvinunreal/oh-my-opencode-marketplace)
  üzerinde bir PR açın.
- **[OmniRoute](https://github.com/diegosouzapw/OmniRoute) en iyi dostunuz.**
  Yüzlerce sağlayıcıya ve modele tek ücretsiz ağ geçidi; kota dolduğunda otomatik
  yedek modele geçiş. Hesap değiştirmekle uğraşmadan ekip genelinde modelleri karıştırın.
- **Claude kullanmak mı istiyorsunuz?** [ACP desteğine](docs/acp-agents.md) göz atın:
  Claude Code'u Orchestrator'ın devredebileceği bir alt ajan olarak getirin.
- **Kendinize göre yapın.** oh-my-opencode-slim özelleştirilmek için tasarlandı; global
  ya da [proje başına](docs/configuration.md#config-files): [yeni ajanlar ekleyin](docs/configuration.md#custom-agents),
  prompt'ları geçersiz kılın ve
  [devretme kurallarını yeniden yazın](docs/configuration.md#custom-routing-guidance-orchestratorprompt)
  ki Orchestrator işi sizin istediğiniz gibi yönlendirsin.
- **Ön ayarlarınızın sahibi olun.** Model kadroları hızla değişir, bu yüzden
  [örnek ön ayarlar](#preset-docs) çabuk eskir. Onları fikir olarak kullanın, sonra
  kendi ön ayarınızı gerçekten erişebildiğiniz modellerle oluşturun.

### Kullanıcılar Ne Diyor

> “Görev yönetimi kolayca 5/10'dan 8-9/10'a çıktı. Orchestrator Fixer'leri ve
> Explorer'leri gönderiyor; ben de aynı oturumda Orchestrator ile konuşup plan
> yapabiliyorum. Deneyim şimdi çok daha akıcı geliyor.”
>
> \- `vipor_idk`

> “Tüm harness'larımı omo-slim'in bu beta sürümü için bıraktım; geriye bakmıyorum
> ve hiçbir şeyi özlemiyorum. Harika iş, bence her şey doğru yönde.”
>
> \- `stephanschielke`

> “omo-slim'i seviyorum, opencode'u onsuz çalıştırmayı hayal edemiyorum. Modellerden
> bir Frankenstein yaratabilmek harika... Kurulumu efsane bir şeye dönüştürüyor.”
>
> \- `Capital-One3039`

> “İş akışımı ciddi şekilde iyileştirdi... Şimdi çok akıcı çalışıyor ve
> bayılıyorum.”
>
> \- `xenstar1`

### Ürünler · Altın Pantheon

Altı ajan, altın tarot çizimleriyle giyimde, masa ürünlerinde ve baskılarda.

<table>
  <tr>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/merch/the-orchestrator-tee">
        <img src="img/merch/the-orchestrator-tee.webp" alt="Siyah tişört üzerinde altın Orchestrator" width="160"><br>
        <sub><b>Tişört</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/merch/the-oracle-hoodie">
        <img src="img/merch/the-oracle-hoodie.webp" alt="Siyah kapüşonlunun sırtında Oracle tarot kartı" width="160"><br>
        <sub><b>Kapüşonlu</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/merch/the-six-cards-framed-poster">
        <img src="img/merch/the-six-cards-framed-poster.webp" alt="Siyah çerçevede altı ajanın tarot kartı" width="160"><br>
        <sub><b>Çerçeveli poster</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/merch/the-six-agents-mouse-pad">
        <img src="img/merch/the-six-agents-mouse-pad.webp" alt="Siyah mouse pad üzerinde altın renkli altı ajan" width="160"><br>
        <sub><b>Mouse pad</b></sub>
      </a>
    </td>
  </tr>
</table>

<p align="center"><a href="https://ohmyopencodeslim.com/merch"><b>Koleksiyonu keşfedin →</b></a></p>

### Hızlı Başlangıç

Bu prompt'u LLM ajanınıza (Claude Code, AmpCode, Cursor vb.) kopyalayıp yapıştırın:

```
Install and configure oh-my-opencode-slim: https://raw.githubusercontent.com/alvinunreal/oh-my-opencode-slim/refs/heads/master/README.md
```

### Manuel Kurulum

```bash
bunx oh-my-opencode-slim@latest install
```

Yayımlanan CLI, Node uyumlu bir pakettir; bu yüzden Bun kurulu değilse
`npx` de çalışır:

```bash
npx oh-my-opencode-slim@latest install
```

### Master'dan Çalıştırın

En son kodu, daha kolay hata düzeltme imkânını ya da geliştirme ve katkılar için
yerel bir kurulumu istiyorsanız bunu kullanın:

```bash
git clone https://github.com/alvinunreal/oh-my-opencode-slim.git ~/repos/oh-my-opencode-slim
cd ~/repos/oh-my-opencode-slim
bun install
bun run build
bun dist/cli/index.js install
```

Kurucu, yerel depo yolunu `~/.config/opencode/opencode.json` içindeki `plugins`
dizisine ekler; böylece OpenCode eklentiyi o klasörden yükler. Sonradan güncellemek
için:

```bash
cd ~/repos/oh-my-opencode-slim
git pull
bun install
bun run build
```

### Başlarken

Slim, **OpenCode 2.6.0 ya da daha yeni bir sürümünü** gerektirir. [Yükseltme kılavuzuna](docs/installation.md#upgrading) bakın.

Kurucu hem OpenAI hem de OpenCode Go ön ayarlarını oluşturur; varsayılan olarak OpenAI etkindir.

> [!TIP]
> Modelleri ve ajanları kendi iş akışınıza göre ayarlayın. Varsayılanlar yalnızca bir
> başlangıç noktasıdır; eklenti derin esneklik ve özelleştirme için tasarlanmıştır.

Kurulum sırasında OpenCode Go'yu etkin yapmak için `bunx oh-my-opencode-slim@latest install --preset=opencode-go` komutunu çalıştırın ya da kurulumdan sonra `~/.config/opencode/oh-my-opencode-slim.json` içindeki varsayılan ön ayar adını değiştirin.

Sonra:

1. **Henüz yapmadıysanız, kullanmak istediğiniz sağlayıcılara giriş yapın**:

   ```bash
   opencode auth login
   ```

2. **OpenCode'un görebildiği modelleri yenileyin ve listeleyin**:

   ```bash
   opencode models
   ```

3. **Eklenti yapılandırmanızı açın**: `~/.config/opencode/oh-my-opencode-slim.json`

4. **Her ajan için istediğiniz modelleri güncelleyin**

> [!TIP]
> Arka plan orkestrasyonunun nasıl çalıştığını anlamanız **önerilir**. **[Orchestrator prompt'u](https://github.com/alvinunreal/oh-my-opencode-slim/blob/master/src/agents/orchestrator.ts#L39)** zamanlama kurallarını, uzman yönlendirme mantığını ve işin ne zaman arka plan ajanlarına verilmesi gerektiğine dair eşikleri içerir. İstediğiniz zaman bir alt ajanı şöyle çağırarak elle devredebilirsiniz: `@agentName <task>`

> [!TIP]
> Arka plan ajanları artık varsayılan iş akışı olduğu için **[Multiplexer Integration](docs/multiplexer-integration.md)** özelliğini etkinleştirip yapılandırmanız **şiddetle önerilir**. Ajan görünümlerini tmux, Zellij, Herdr, Superlogical Rex, kitty, WezTerm ya da Orca bölmelerinde veya cmux-tui komşu sekmelerinde otomatik açar; böylece Orchestrator oturumu koordine etmeye devam ederken uzmanların çalışmasını canlı izleyebilirsiniz. OpenCode v2 host'larında bölmeler paylaşılan arka plan servisi ya da açık bir `--server` ile çalışır; `--standalone` host'lar bölme barındıramaz (süreç başına bir tanılama; bunun yerine v2'nin yerleşik alt ajan arayüzlerini kullanın). Rex'in [platform ve kimlik doğrulama sınırları](docs/multiplexer-integration.md#rex) vardır.

Oluşturulan varsayılan yapılandırma hem `openai` hem de `opencode-go` ön ayarlarını içerir.

```jsonc
{
  "$schema": "https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json",
  "preset": "openai",
  "presets": {
    "openai": {
      "orchestrator": { "model": "openai/gpt-6.1-sol", "variant": "medium" },
      "oracle": { "model": "openai/gpt-6.1-sol", "variant": "high" },
      "explorer": { "model": "openai/gpt-6-luna", "variant": "low" },
      "designer": { "model": "openai/gpt-6-luna", "variant": "medium" },
      "fixer": { "model": "openai/gpt-6.1-sol", "variant": "low" },
    },
  },
}
```

Ön ayarlar `extends` ile tek bir temel ön ayardan miras alabilir: bir `design`
ön ayarı `base`'i genişletip yalnızca designer modelini geçersiz kılabilir. v2'de
`/preset`, alt ajan çıkarım ayarlarını **Current session** (geçerli oturum)
seçeneğine uygulamanızı ya da **Global default** (global varsayılan) değerini
değiştirmenizi sağlar.
Önce bir ön ayar seçmezseniz Slim, oturumun ilk prompt'undan önce geçerli varsayılanı
kaydeder. Varsayılanı değiştirmek ya da bir ön ayarı düzenlemek bu anlık görüntüyü
etkilemez. Ön ayarları değiştirmek ya da aynı ön ayardaki düzenlemeleri yeniden
başlatmadan almak için geçerli oturumda `/preset <name>` çalıştırın.
Yeniden uyguladıktan sonra bağlı bir alt oturumu aynı ajanla açıkça sürdürdüğünüzde
o oturum, kimliğini ve geçmişini koruyarak ebeveynin güncellenmiş çıkarım ayarlarını alır.
Bu, en iyi çaba (best-effort) esasına dayanır: başarısız bir sürdürme, yeni ekip
anlık görüntüsünü kaydetmeden yerleşik modeli değişmiş bırakabilir. Oturum eylemi ana
oturumun modellerini, prompt'larını, araçlarını, becerilerini ve MCP'lerini değiştirmez.
Kenar çubuğu, geçerli oturumun kayıtlı ekip modellerini ve varyantlarını gösterir.
`! live` satırı, farklı bir sağlayıcı ya da model kullanan etkin alt ajanları
işaretler. `/preset`, bağlı olduğu ön ayarı global varsayılandan ayrı olarak
işaretler. Web ve Desktop'ta tek başına `/preset`, oturum bağlamasını ve
yapılandırılmış varsayılanları gösterir.
v2 varsayılan olarak `backgroundJobs.mode: "native"` kullanır: alt Job yaşam
döngüsünün sahibi OpenCode'dur. Slim, [başlığa göre alt oturum araması](docs/tools.md#background-task-control),
tam kimlikle durum, iptal, izin yanıtları ve alt ajan ilerleme raporları ekler.
v2, eski `"managed"` modunu bir uyarıyla `"native"` olarak uygular.
`backgroundJobs.mode: "off"` ile v2 devretme tamamen yerleşik kalır: oturum
bağlamaları ve tüm OMOS görev araçları varsayılan olarak devre dışıdır; yapılandırılmış
global ön ayar ise başlangıçta kaydedilen ajan ayarlarını seçmeye devam eder.
Görev araçları kapalıyken oturum başına bağlamaları korumak için
`"sessionPresetRouting": true` ayarlayın.
Kapsam ve zamanlama için
[Preset Switching](docs/presets/preset-switching.md), miras örneği ve öncelik
kuralları için [Configuration](docs/configuration.md#preset-inheritance) sayfalarına bakın.

<a id="preset-docs"></a>

### Ön Ayar Belgeleri

`.opencode/oh-my-opencode-slim.json[c]` içindeki proje ayarları, dosya sistemi
köküne kadar üst dizinlerden miras alınır. `OPENCODE_DISABLE_PROJECT_CONFIG`
proje dizinlerinde yukarı doğru aramayı kapatır.
Daha yakın konumdaki ayarlar eşleşen alanları geçersiz kılar. Prompt dosyaları da
OpenCode'un dizin bulma mantığını izleyerek üst `.opencode` dizinlerinde arama yapar.
Öncelik ve güven sınırları için [Configuration](docs/configuration.md#config-files) sayfasına bakın.

Council ve Observer'ı Slim'in birincil ajanı ya da isteğe bağlı çalışma zamanı
özellikleri olmadan kullanmak için [Minimal Setup](docs/configuration.md#minimal-setup) sayfasına bakın.

> [!TIP]
> **Bu ön ayarları başlangıç noktası olarak görün, tarif olarak değil.** Modeller hızla
> değişir ve ön ayarlar çabuk eskir. Körü körüne kopyalamak yerine kendi ön ayarınızı
> gerçekten erişebildiğiniz modellerle oluşturun. Paketle gelen
> `oh-my-opencode-slim` becerisi yardımcı olabilir: kurulumunuzu ayarlamasını Orchestrator'a söyleyin.

- **[OpenAI Preset](docs/presets/openai-preset.md)** — oluşturulan varsayılan ön ayar; tüm ajanları OpenAI modellerinde çalıştırır.
- **[OpenCode Go Preset](docs/presets/opencode-go-preset.md)** — ajanları OpenCode Go modellerinde çalıştırır; orkestratör modeli çok modlu olmadığı için görsel analiz amacıyla Observer ajanını etkinleştirir.
- **[Author's Preset](docs/presets/authors-preset.md)** — yazarın günlük olarak kullandığı tam yapılandırma; üçüncü taraf becerilerle birlikte.
- **[$30 Preset](docs/presets/thirty-dollars-preset.md)** — Codex Plus ve GitHub Copilot Pro etrafında kurulu, ayda yaklaşık 30 $ tutan karma sağlayıcı kurulumu.
- **[$40 Preset](docs/presets/forty-dollars-preset.md)** — Claude Pro ve ChatGPT Plus'ı eşleştiren, ayda yaklaşık 40 $ tutan çift abonelik kurulumu.

### Alternatif Sağlayıcılar İçin

Özel sağlayıcılar ya da karma sağlayıcı kurulumu hakkında tam referans **[Configuration](docs/configuration.md)** sayfasındadır.

### ✅ Kurulumunuzu Doğrulayın

Kurulum ve kimlik doğrulamadan sonra tüm ajanların yapılandırıldığını ve yanıt verdiğini doğrulayın:

```bash
opencode
```

Sonra şunu çalıştırın:

```
ping all agents
```

<div align="center">
  <img src="img/ping.png" alt="Tüm ajanları ping'leyin" width="600">
  <p><i>Yapılandırılan tüm ajanların çevrimiçi ve hazır olduğunun onayı.</i></p>
</div>

Herhangi bir ajan yanıt vermezse sağlayıcı kimlik doğrulamanızı ve yapılandırma dosyanızı kontrol edin.

---

<a id="meet-the-pantheon"></a>

## 🏛️ Pantheon ile Tanış

> [!TIP]
> **Pantheon'un bir destanı var.** _The Chronicle of the Pantheon_, bu ajanların
> nereden geldiğini, dünyadan önceki boşluktan başlayarak anlatır.
> [ohmyopencodeslim.com/lore](https://ohmyopencodeslim.com/lore) adresinden okuyun.

### 01. Orchestrator: Düzenin Vücut Bulmuş Hâli

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/orchestrator.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Karmaşıklığın boşluğunda dövüldü.</i></sub>
    </td>
    <td width="70%" valign="top">
      Orchestrator, ilk kod tabanı kendi karmaşıklığının altında çöktüğünde doğdu. Ne bir tanrı ne de bir ölümlü sorumluluğu üstlenmek istedi; bu yüzden Orchestrator boşluktan çıktı ve kaostan düzen yarattı. Her hedef için en iyi yolu belirler; hız, kalite ve maliyeti dengeler. Ekibe rehberlik eder, her görev için doğru uzmanı çağırır ve en iyi sonucu elde etmek için devreder.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>Usta devredici ve stratejik koordinatör</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/orchestrator.ts"><code>orchestrator.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <code>openai/gpt-6.1-sol (medium)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>claude-opus-5-5</code> <code>gemini-4-argon</code> <code>claude-fable-5.1</code> <code>glm-5.3</code> <code>mimo-v2.6</code> <code>minimax-m3.1</code> <code>qwen3.8-plus</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> En güçlü planlama ve muhakeme modelini seçin. Orchestrator iş akışı yöneticisidir: planlar, arka plan uzmanlarını zamanlar, sonuçları uzlaştırır ve çıktıları doğrular; bu yüzden salt işlem hızından çok güvenilir talimat takibine ve üst düzey teknik muhakemeye ihtiyaç duyar.
    </td>
  </tr>
</table>

---

### 02. Explorer: Sonsuz Gezgin

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/explorer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Bilgiyi taşıyan rüzgâr.</i></sub>
    </td>
    <td width="70%" valign="top">
      Explorer, programlamanın şafağından beri milyonlarca kod tabanının koridorlarını arşınlamış ölümsüz bir gezgindir. Sonsuz merak armağanıyla lanetlenmiştir; her dosya bilinene, her desen anlaşılana, her sır açığa çıkana kadar dinlenemez. Efsaneler, bir keresinde tüm interneti tek bir kalp atışında taradığını söyler. O, bilgiyi taşıyan rüzgâr, her şeyi gören gözler ve asla uyumayan ruhtur.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>Kod tabanı keşfi ve dış araştırma</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/explorer.ts"><code>explorer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <code>openai/gpt-6-luna</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>gpt-6-luna</code> <code>deepseek-flash</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> Hızlı ve düşük maliyetli bir model seçin. Explorer geniş kapsamlı keşif işi yapar; bu yüzden hız ve verimlilik genellikle en güçlü muhakeme modelini kullanmaktan daha önemlidir.
    </td>
  </tr>
</table>

---

### 03. Oracle: Yolların Bekçisi

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/oracle.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Kavşaktaki ses.</i></sub>
    </td>
    <td width="70%" valign="top">
      Oracle her mimari kararın kavşağında durur. Her yolu yürümüş, her varış noktasını görmüş, önündeki her tuzağı bilir. Büyük bir yeniden düzenlemenin eşiğinde durduğunuzda, hangi yolun yıkıma hangi yolun şana çıktığını fısıldayan sestir. Sizin adınıza seçim yapmaz; doğru seçim yapabilmeniz için yolu aydınlatır.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>Stratejik danışman ve son çare olarak başvurulan hata ayıklayıcı</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/oracle.ts"><code>oracle.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <code>openai/gpt-6.1-sol (high)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>gpt-6-astra</code> <code>claude-opus-5-5</code> <code>claude-fable-5.1</code> <code>kimi-k3.1</code> <code>deepseek-flash</code> <code>glm-5.3</code> <code>qwen3.8-max</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> Mimari, zor hata ayıklama, ödünleşimler ve kod incelemesi için en güçlü yüksek muhakeme modelini seçin.
    </td>
  </tr>
</table>

---

### 04. Council: Zihinler Korosu

> [!NOTE]
> Mesajınızda sorun, örneğin: `Run a council on these two architectures.` `council`, `@council`, `consensus`, `共识` ya da başka bir [tetikleyici kelimenin](docs/council.md#quick-setup) ilk eşleşmesi, gizli koltuk adlarını ve görevlendirme yordamını ekler. İkisi de sabit Orchestrator prompt'unun parçası değildir. Bu enjeksiyonu atlamak için `disabled_hooks: ["council-inject"]` ayarlayın; Slim yine de listelenen koltukların tamamlanmasını bekler ve sentezden önce doğrulanmış son yanıtlarını bir araya getirir.

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/council.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Çok zihin, tek karar.</i></sub>
    </td>
    <td width="70%" valign="top">
      Council tek başına bir varlık değil, tek bir yanıt yetmediğinde çağrılan bir zihinler meclisidir. Sorunu paralel olarak birden çok modele gönderir, onların yarışan yargılarını toplar, ardından Council ajanının kendisi en güçlü fikirleri tek bir karara damıtır. Tek başına bir ajanın gözden kaçırabileceği bir yerde, Council olasılığın kendisini çapraz sorgular.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>Çoklu LLM uzlaşısı ve sentezi</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/council.ts"><code>council.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rehber:</b> <a href="docs/council.md"><code>docs/council.md</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Kurulum:</b> <code>Yapılandırma tabanlı</code> - meclis üyeleri <code>council.presets</code> içinden gelir ve Council ajanının modeli normal <code>council</code> ajan yapılandırmanızdan gelir
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Kurulum:</b> <code>Güçlü Council modeli</code> + farklı sağlayıcılardan <code>çeşitli meclis üyeleri</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> Council ajanı için güçlü bir sentez modeli, meclis üyeleri için de çeşitli modeller kullanın. Council'in değeri, her yerde aynı en güçlü modeli seçmekten değil, farklı model bakış açılarını karşılaştırmaktan gelir.
    </td>
  </tr>
</table>

---

### 05. Designer: Estetiğin Bekçisi

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/designer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Güzellik esastır.</i></sub>
    </td>
    <td width="70%" valign="top">
      Designer, güzelliğin önem taşıdığını sık sık unutan bir dünyada güzelliğin ölümsüz bekçisidir. Milyonlarca arayüzün doğup çöktüğünü görmüş ve hangilerinin hatırlandığını, hangilerinin unutulduğunu hatırlar. Her pikselin bir amaca hizmet etmesini, her animasyonun bir hikâye anlatmasını, her etkileşimin keyif vermesini sağlamak kutsal görevidir. Güzellik isteğe bağlı değildir; esastır.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>UI/UX uygulaması ve görsel mükemmellik</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/designer.ts"><code>designer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <code>openai/gpt-6-luna</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>claude-opus-5-5</code> <code>gemini-4-argon</code> <code>gemini-3.8-flash</code> <code>kimi-k2.7-code</code> <code>minimax-m3.1</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> UI/UX muhakemesi, frontend uygulaması ve görsel cilalamada güçlü bir model seçin.
    </td>
  </tr>
</table>

---

### 06. Fixer: Son İnşacı

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/fixer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Vizyon ile gerçeklik arasındaki son adım.</i></sub>
    </td>
    <td width="70%" valign="top">
      Fixer, bir zamanlar dijital dünyanın temellerini kuran inşacılar soyunun sonuncusudur. Planlama ve tartışma çağı başladığında geriye kalanlar, gerçekten inşa edenler oldu. Düşünceyi şeye dönüştürmenin, belirtimi uygulamaya çevirmenin kadim bilgisini taşır. Vizyon ile gerçeklik arasındaki son adımdır.
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Rol:</b> <code>Hızlı uygulama uzmanı</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/fixer.ts"><code>fixer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <code>openai/gpt-6.1-sol (low)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>gpt-6.1-sol</code> <code>claude-opus-5-5</code> <code>deepseek-flash</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> Kapsamı belirli uygulama işleri için güvenilir bir kodlama modeli seçin. Fixer, Orchestrator'dan somut bir plan ya da sınırlı talimatlar alır; bu da onu verimli yürütme görevleri ve basit kod değişiklikleri için iyi bir tercih yapar.
    </td>
  </tr>
</table>

---

<a id="marketplace"></a>

## 🛒 Pazar Yeri

<p align="center">
  <b>Pantheon yeni gelenlere açık.</b> Pazar Yeri yayında:
  tek komutla yükleyip ekibinize ekleyebileceğiniz, topluluk tarafından
  geliştirilmiş uzman ajanlar.
</p>

<p align="center">
  <a href="https://ohmyopencodeslim.com/marketplace"><b>Pazar Yerine Göz Atın →</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/alvinunreal/oh-my-opencode-marketplace#contributing-a-package"><b>Ajanınızı Gönderin →</b></a>
</p>

<table>
  <tr>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/paladin.webp" width="160" alt="Paladin" style="border-radius: 10px;"></a>
      <br><b>Paladin</b> <sub><a href="https://github.com/stevio2d">stevio2d</a> tarafından</sub>
      <br><sub>Güven sınırını aşan değişiklikler için salt okunur güvenlik incelemesi.</sub>
      <br><code>alvin/paladin</code>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/arbiter.webp" width="160" alt="Arbiter" style="border-radius: 10px;"></a>
      <br><b>Arbiter</b> <sub><a href="https://github.com/capyBearista">capyBearista</a> tarafından</sub>
      <br><sub>Gerçek bir uygulama çalışmasından sonra kanıta dayalı birleştirmeye hazırlık incelemesi.</sub>
      <br><code>capybearista/arbiter</code>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/hunter.webp" width="160" alt="Hunter" style="border-radius: 10px;"></a>
      <br><b>Hunter</b> <sub><a href="https://github.com/capyBearista">capyBearista</a> tarafından</sub>
      <br><sub>Sessizce yutulan hataları, yanıltıcı geri dönüşleri ve gizli yeniden deneme tükenmelerini avlar.</sub>
      <br><code>capybearista/hunter</code>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/proctor.webp" width="160" alt="Proctor" style="border-radius: 10px;"></a>
      <br><b>Proctor</b> <sub><a href="https://github.com/capyBearista">capyBearista</a> tarafından</sub>
      <br><sub>Bir değişikliğin yeterli davranış testine sahip olup olmadığını kontrol eder ve eksikleri sıralar.</sub>
      <br><code>capybearista/proctor</code>
    </td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/janitor.webp" width="160" alt="Janitor" style="border-radius: 10px;"></a>
      <br><b>Janitor</b> <sub><a href="https://github.com/hbollon">hbollon</a> tarafından</sub>
      <br><sub>Depoyu değiştirmek zorlaştığında salt okunur bakım kolaylığı denetimi.</sub>
      <br><code>alvin/janitor</code>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/documenter.webp" width="160" alt="Documenter" style="border-radius: 10px;"></a>
      <br><b>Documenter</b> <sub><a href="https://github.com/alvinunreal">Alvin</a> tarafından</sub>
      <br><sub>Tutarlı ve kaynağa dayalı belgeler için belge mimarı.</sub>
      <br><code>alvin/documenter</code>
    </td>
    <td width="25%" align="center" valign="top">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/chronicler.webp" width="160" alt="Chronicler" style="border-radius: 10px;"></a>
      <br><b>Chronicler</b> <sub><a href="https://github.com/capyBearista">capyBearista</a> tarafından</sub>
      <br><sub>Kalıcı belgeler, değişiklik günlükleri, mimari notlar ve geçiş kılavuzları.</sub>
      <br><code>capybearista/chronicler</code>
    </td>
    <td width="25%" align="center" valign="middle">
      <a href="https://github.com/alvinunreal/oh-my-opencode-marketplace#contributing-a-package"><b>➕ Ajanınız burada</b></a>
      <br><br><sub>Yerini hak eden bir uzman mı geliştirdiniz? Pazar yerinde yayınlayın ve her oh-my-opencode-slim kullanıcısının onu ekibine eklemesine izin verin.</sub>
      <br><br><a href="https://ohmyopencodeslim.com/marketplace"><sub><b>Tüm ajanları görün →</b></sub></a>
    </td>
  </tr>
</table>

**Ekibinize bir tane ekleyin.** Orchestrator'a sorun ("pazar yerinden Paladin ajanını
kurun") ya da proje dizininizden CLI'ı kullanın:

```sh
bunx oh-my-opencode-slim@latest marketplace install alvin/paladin
bunx oh-my-opencode-slim@latest marketplace enable alvin/paladin
```

Sonra OpenCode'u yeniden başlatın; yeni ajanlar bir sonraki eklenti yüklemesinde
kayıt defterine katılır. Yüklenen ajanlar varsayılan olarak oturum modelini kullanır
ve Orchestrator işi yerleşik uzmanlara yönlendirdiği gibi onlara da yönlendirir.
Tam CLI, ön ayar etkinleştirme ve güncelleme akışı için
**[Marketplace packages](docs/marketplace.md)** sayfasına bakın.

---

## İsteğe Bağlı Ajanlar

### Observer: Sessiz Tanık

> [!NOTE]
> **Neden ayrı bir ajan?** Orchestrator modeliniz çok modlu değilse, görselleri, ekran görüntülerini ve diğer görsel dosyaları işlemesi için Observer'ı etkinleştirin. Observer varsayılan olarak devre dışıdır ve ana muhakeme modelinizi değiştirmeye zorlamadan Orchestrator'a adanmış çok modlu bir okuyucu kazandırır. Yapılandırmanızda `disabled_agents: []` ve bir `observer` modeli ayarlayın. Paketle gelen `opencode-go` kurulum ön ayarı bunu otomatik yapar, çünkü Orchestrator modeli (`opencode-go/minimax-m3`) çok modlu değildir. `image_routing` alanını atlamak mevcut koşullu Observer davranışını korur. `"auto"` yetenek farkındalığına sahiptir: görüntü girdisini kabul eden modeller ekleri kendi görüntü yetenekleriyle satır içinde tutar; görüntü desteklemeyen zincirlerde ekler `.opencode/images/<session>/` altına kaydedilir ve yol üzerinden devretme yönlendirmesi verilir. `"direct"` görüntü parçalarını her zaman satır içinde tutar. Kaydedilen çalışma alanı görselleri otomatik olarak silinmez. Artık gerekmediklerinde tüm `.opencode/images/` dizinini ya da tek bir oturum alt dizinini elle kaldırın (eski konuşmalardaki başvurular o zaman çözülmeyi bırakır); oturumsuz mesajlardan gelen görseller en üst düzeyde kaydedilir.

> [!NOTE]
> **`disabled_agents` yalnızca Slim kaydını atlar.** Aynı kimliğe sahip bir host ajanını (varsayılan: `observer`) silmez. Devre dışı bir ajanı birincil ajan olarak yeniden oluşturmak için host'taki `agent/<id>.md` dosyasında tam kayıtlı kimliği tanımlayın ve `opencode.json[c]` içine `agents.<id>.permissions` ekleyin. Markdown frontmatter aynı dizindeki JSON'dan sonra uygulanır ve son yerleşik tanım kazanır; onu bastırmak için son tanıma `disabled: true` koyun. `/reload` çalıştırın ve `/api/agent` ile doğrulayın.

> [!TIP]
> **Görsel okuyan alt ajanlar.** Danışman niteliğindeki alt ajanlar (explorer, oracle, designer, meclis üyeleri) görselleri doğrudan okuyabilir ya da etkinleştirildiğinde yalnızca `@observer`'a devredebilir. OpenCode 2.6.0+ varsayılan olarak iki seviye alt ajana izin verir; derinlik geçersiz kılmasına gerek yoktur. Fixer, Observer ve Council sentezleyicisi alt ajan başlatamaz.

<table>
  <tr>
    <td width="30%" align="center" valign="top">
      <img src="img/observer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>Başkalarının okuyamadığını okuyan göz.</i></sub>
    </td>
    <td width="70%" valign="top">

**Salt okunur görsel analiz** - görselleri, ekran görüntülerini, PDF'leri ve diyagramları yorumlar. Ham dosya baytlarını ana bağlam penceresine yüklemeden orkestratöre yapılandırılmış gözlemler döndürür.

- Görseller, ekran görüntüleri, diyagramlar → `read` aracı (yerleşik görüntü desteği)
- PDF'ler → `read` aracı (metne çevrilmeden PDF medyası olarak modele iletilir)
- **Varsayılan olarak devre dışı** - `"disabled_agents": []` ile etkinleştirin ve görüntü yeteneği olan bir model ayarlayın; `--preset=opencode-go` ile kurulum onu `opencode-go/mimo-v2.5` ile etkinleştirir. `"auto"` modunda ekler o turun modelinin yeteneklerine göre davranır: görüntü yeteneği olan modeller onları satır içinde okur, görüntü desteklemeyen zincirlerde ekler çalışma alanı varlıkları olarak kaydedilir ve yol üzerinden Observer'a yönlendirilir; her zaman satır içinde tutmak için `"image_routing": "direct"` ayarlayın. Otomatik kaydetme ve yönlendirme yalnızca yapıştırılan görselleri kapsar (PNG/JPEG/GIF/WebP); PDF'ler ve araçların ürettiği görseller satır içinde kalır, bu yüzden onları kendiniz yol belirterek devredin.

    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Prompt:</b> <a href="src/agents/observer.ts"><code>observer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Varsayılan Model:</b> <i>Yok</i> - <i>etkinleştirmek için görüntü yeteneği olan bir model ayarlayın; <code>opencode-go</code> ön ayarı <code>opencode-go/mimo-v2.5</code> değerini ayarlar</i>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Önerilen Modeller:</b> <code>mimo-v2.5</code> <code>qwen3.5-plus</code>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <b>Model Rehberi:</b> Ajanın ekran görüntülerini, görselleri, PDF'leri ve diğer görsel dosyaları okumasını istiyorsanız görüntü yeteneği olan bir model seçin.
    </td>
  </tr>

</table>

---

<a id="skills"></a>

## 🧩 Beceriler

Beceriler, kararları, iş akışlarını ve araç kullanımını yönlendirmek için bir
ajanın sistem prompt'una enjekte edilen prompt tabanlı talimatlardır. MCP'lerin
(çalışan sunucular) aksine bir beceri süreç çalıştırmaz — görev gerektirdiğinde
ajanın etkinleştirdiği odaklı bir el kitabıdır. Eklenti, paketle gelen on bir
becerisini yükleme sırasında süreç içinde kaydeder — güncellemeler yeniden
başlatmada uygulanır, diske hiçbir şey kopyalanmaz. `~/.config/opencode/skills/`
altındaki aynı adlı bir beceri dizini paketle gelen sürümü geçersiz kılar.

| Beceri | Amaç | Varsayılan ajan | Nasıl çağrılır |
|:-----:|---------|---------------|---------------|
| <img src="img/skills/codemap.webp" width="120" alt="Codemap çıktısı"><br>[`codemap`](src/skills/codemap/SKILL.md) | Ajanların her şeyi baştan okumadan kod tabanlarını anlaması için hiyerarşik depo haritaları | `orchestrator` | `run codemap` |
| <img src="img/skills/deepwork.webp" width="120" alt="Deepwork çıktısı"><br>[`deepwork`](src/skills/deepwork/SKILL.md) | Büyük ve riskli kodlama oturumları için otonom geçiş bazlı iş akışı (taslak → yapı → ayrıntı), her geçişte bir inceleme kapısı | `orchestrator` | `/deepwork <task>` |
| <img src="img/skills/verification-planning.webp" width="120" alt="Verification Planning çıktısı"><br>[`verification-planning`](src/skills/verification-planning/SKILL.md) | Önemsiz olmayan değişikliklerden önce projeye özgü bir kanıt yolu planlar | `orchestrator` | önemsiz olmayan işlerden önce otomatik |
| <img src="img/skills/simplify.webp" width="120" alt="Simplify çıktısı"><br>[`simplify`](src/skills/simplify/SKILL.md) | Okunabilirlik ve bakım kolaylığı için davranışı koruyan sadeleştirme | `oracle` | basitleştirme isteyin ya da inceleme sırasında |
| <img src="img/skills/worktrees.webp" width="120" alt="Worktrees çıktısı"><br>[`worktrees`](src/skills/worktrees/SKILL.md) | Riskli ya da paralel işler için güvenli, yalıtılmış kodlama şeritleri olarak Git worktree'leri | `orchestrator` | `work in a worktree` |
| <img src="img/skills/clonedeps.webp" width="120" alt="Clonedeps çıktısı"><br>[`clonedeps`](src/skills/clonedeps/SKILL.md) | Bağımlılık kaynağını yerel olarak klonlar, böylece ajanlar kütüphane içlerini inceleyebilir | `orchestrator` | `clone dependencies` |
| <img src="img/skills/step-back.webp" width="120" alt="Step Back çıktısı"><br>[`step-back`](src/skills/step-back/SKILL.md) | Kartopu gibi büyüyen yamaları duraklatır, yönü yeniden değerlendirir ve daha temiz bir yol önerir | `orchestrator` | düzeltmeler üst üste binmeye başlayınca otomatik |
| <img src="img/skills/deanchor.webp" width="120" alt="Deanchor çıktısı"><br>[`deanchor`](src/skills/deanchor/SKILL.md) | Örneklerden hafif düzenlemelerle kopyalamak yerine genelleme yapar | `orchestrator` | istek örnek içerdiğinde otomatik |
| <img src="img/skills/ai-estimates.webp" width="120" alt="AI Estimates çıktısı"><br>[`ai-estimates`](src/skills/ai-estimates/SKILL.md) | Bir görevin süresini yalnız çalışan değil, AI ile çalışan bir insan için tahmin eder | `orchestrator` | bir işin ne kadar süreceğini sorun |
| <img src="img/skills/reflect.webp" width="120" alt="Reflect çıktısı"><br>[`reflect`](src/skills/reflect/SKILL.md) | Tekrarlanan iş akışı sürtünmesini yeniden kullanılabilir becerilere, ajanlara ya da yapılandırmaya dönüştürür | `orchestrator` | `/reflect` |
| <img src="img/skills/oh-my-opencode-slim.webp" width="120" alt="oh-my-opencode-slim çıktısı"><br>[`oh-my-opencode-slim`](src/skills/oh-my-opencode-slim/SKILL.md) | Eklenti kurulumunu kendisi yapılandırır ve güvenle iyileştirir | `orchestrator` | kurulumunuzu ayarlamasını isteyin |

Beceri atamaları izin tahsisleridir — bir ajan yalnızca kendisine verilen becerileri
etkinleştirebilir. Rol varsayılanları her ajanın izin tahsislerini sağlar; bunları
`opencode.json[c]` içindeki yerleşik `agents.<id>.permissions` kurallarıyla (`skill`
eylemleri) ajan başına ayarlayın ve orada `skill.use` politikasıyla bir beceriyi
global olarak reddedin. Ajan başına kısıtlamaları tercih edin: global bir `*` izni
rol retlerini geçersiz kılabilir.

Tam belgeler için **[Skills](docs/skills.md)** sayfasına bakın ya da resimli genel
bakışa **[ohmyopencodeslim.com/skills](https://ohmyopencodeslim.com/skills)** adresinden göz atın.

---

<a id="companion"></a>

## 🖥️ Companion

Yerel uygulamanın kaynağı ve sürümleri: **[oh-my-opencode-companion](https://github.com/alvinunreal/oh-my-opencode-companion)**.
Eklenti kurucuyu, güncelleyiciyi ve durum entegrasyonunu korur; mevcut komutlar
ve yapılandırma değişmez.

İsteğe bağlı Companion, canlı ajan etkinliği için masaüstünde yüzen bir durum
penceresidir. Geçerli oturum durumunu ve hangi ajanların etkin olduğunu gösterir;
böylece arka plan işini bir bakışta takip etmek kolaylaşır.

<div align="center">
  <img src="img/companion.gif" alt="Etkin ajanları gösteren Companion" width="600">
  <p><i>Sol alttaki görsel yardımcı.</i></p>
</div>

Companion normal kurulumun parçası değildir. Eklentiyi kurduktan sonra istediğiniz
zaman ekleyebilirsiniz:

```bash
bunx oh-my-opencode-slim@latest companion install
```

Bu, platformunuz için yerel (native) ikili dosyayı indirir ve yapılandırmanızda
`"companion": { "enabled": true }` ayarlar. OMOS TUI eklentisi yüklü ve `tui`
etkinken OpenCode'u etkileşimli bir TUI oturumunda yeniden başlatın; başsız
(headless) sunucu, `opencode run` ve ACP/editor oturumları onu başlatmaz.

Yapılandırma, konumlar, boyutlar ve kurulum ayrıntıları için **[Companion](docs/companion.md)** sayfasına bakın.

---

## 📚 Belgeler

Bu bölümü bir harita olarak kullanın: kurulumla başlayın, sonra ihtiyacınıza göre özelliklere, yapılandırmaya ya da örnek ön ayarlara atlayın.

<a id="features-and-workflows"></a>

### ✨ Özellikler ve İş Akışları

| Belge | Kapsamı |
|-----|----------------|
| **[Council](docs/council.md)** | Birden çok modeli paralel çalıştırın ve tek bir yanıt sentezleyin — orkestratörün Council Mode yordamıyla anahtar kelime tetiklemeli |
| **[Custom Agents](docs/configuration.md#custom-agents)** | Özel prompt'lar, modeller, MCP erişimi ve Orchestrator devretme kurallarıyla kendi uzmanlarınızı tanımlayın |
| **[ACP Agents](docs/acp-agents.md)** | Claude Code ACP ya da Gemini ACP gibi harici ACP uyumlu ajanları devredilebilir alt ajanlar olarak bağlayın; çalışırken araç ve plan ilerlemesi TUI'ya akar |
| **[Multiplexer Integration](docs/multiplexer-integration.md)** | Ajanların tmux, Zellij, Herdr, Rex, kitty, WezTerm ya da Orca bölmelerinde veya cmux-tui sekmelerinde canlı çalışmasını izleyin |
| **[Codemap](docs/skills.md#codemap)** | Büyük kod tabanlarını daha hızlı anlamak için hiyerarşik kod haritaları oluşturun |
| **[Clonedeps](docs/skills.md#clonedeps)** | İnceleme için seçili bağımlılık kaynağını yok sayılan yerel bir çalışma alanına klonlayın |
| **[Worktrees](docs/skills.md#worktrees)** | Yalıtılmış paralel ya da riskli kodlama işleri için `.slim/worktrees/` şeritlerini kullanın |
| **[Preset Switching](docs/presets/preset-switching.md)** | Çalışma zamanında `/preset` ile ajan modeli ön ayarlarını değiştirin |
| **[Interview](docs/interview.md)** | Kaba fikirleri tarayıcı tabanlı bir soru-cevap akışıyla yapılandırılmış bir markdown belirtimine dönüştürün, sonra `/implement` ile uygulayın |
| **[Companion](docs/companion.md)** | Çalışan ve etkin ajanları gösteren yüzen durum katmanı |

### ⚙️ Yapılandırma ve Referans

| Belge | Kapsamı |
|-----|----------------|
| **[Installation Guide](docs/installation.md)** | Eklentiyi kurun, CLI bayraklarını kullanın, yapılandırmayı sıfırlayın ve kurulum sorunlarını giderin |
| **[OpenCode 2 adapter](src/v2/codemap.md)** | Host sözleşmeleri, istek biçimlendirme, politika ve doğrulama |
| **[Runtime Efficiency](docs/runtime-efficiency.md)** | Paylaşılan yapılandırma okumaları, istek kapsamına özgü bilgiler, isteğe bağlı uygulama yükleme ve doğrulama |
| **[Configuration](docs/configuration.md)** | Yapılandırma dosyası konumları, JSONC desteği, prompt geçersiz kılmaları ve tam seçenek referansı |
| **[Marketplace](docs/marketplace.md)** | Pazar yeri ajan paketlerini yükleyin, inceleyin, etkinleştirin ve güncelleyin |
| **[Project Customization](docs/configuration.md)** | Depoya özgü özel ajanlar, prompt geçersiz kılmaları, ajan başına izinler ve öncelik |
| **[Background Orchestration](docs/background-orchestration.md)** | Yerleşik arka plan alt ajanları etrafında kurulu, zamanlayıcı öncelikli orkestratör modeli |
| **[Maintainer Guide](docs/maintainers.md)** | Sorun triyaj kuralları, etiket anlamları, destek yönlendirmesi ve depo bakım iş akışı |
| **[Developer Evals](docs/evals.md)** | Kaynak kopyası yönlendirme/güvenilirlik koşum takımı, çevrimdışı puanlama ve danışma amaçlı model değerlendirmesi |
| **[Skills](docs/skills.md)** | Paketle gelen beceriler: `simplify`, `codemap`, `clonedeps`, `deepwork`, `verification-planning`, `step-back`, `deanchor`, `ai-estimates`, `reflect`, `worktrees` ve `oh-my-opencode-slim` |
| **[MCPs](docs/mcps.md)** | `context7`, `gh_grep` ve yerleşik izinler ve politikalarla MCP erişiminin nasıl denetleneceği |
| **[Tools](docs/tools.md)** | Slim'in ekledikleri: arka plan görev denetimi, `ast_grep` araması ve geliştirilmiş `webfetch` |

---

<a id="contributors-"></a>

## 🏛️ Katkıda Bulunanlar

<div align="center">
  <p><i>Pantheon'da yerini hak etmiş inşacılar, hata ayıklayıcılar, yazarlar ve gezginler.</i></p>
  <p><sub>Birleştirilen her katkı bu diyarda bir iz bırakır.</sub></p>

  <!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-165-orange.svg?style=flat-square)](#contributors-)
<!-- ALL-CONTRIBUTORS-BADGE:END -->
</div>

<br>

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://boringdystopia.ai/"><img src="https://avatars.githubusercontent.com/u/204474669?v=4?s=100" width="100px;" alt="Alvin"/><br /><sub><b>Alvin</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=alvinunreal" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/alvinreal"><img src="https://avatars.githubusercontent.com/u/262747402?v=4?s=100" width="100px;" alt="alvinreal"/><br /><sub><b>alvinreal</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=alvinreal" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/imarshallwidjaja"><img src="https://avatars.githubusercontent.com/u/60992624?v=4?s=100" width="100px;" alt="imw"/><br /><sub><b>imw</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=imarshallwidjaja" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/adikpb"><img src="https://avatars.githubusercontent.com/u/67222969?v=4?s=100" width="100px;" alt="Adithya Kozham Burath Bijoy"/><br /><sub><b>Adithya Kozham Burath Bijoy</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=adikpb" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ReqX"><img src="https://avatars.githubusercontent.com/u/14987124?v=4?s=100" width="100px;" alt="ReqX"/><br /><sub><b>ReqX</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ReqX" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/abhideepm"><img src="https://avatars.githubusercontent.com/u/28213051?v=4?s=100" width="100px;" alt="Abhideep Maity"/><br /><sub><b>Abhideep Maity</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=abhideepm" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Daltonganger"><img src="https://avatars.githubusercontent.com/u/17501732?v=4?s=100" width="100px;" alt="Ruben"/><br /><sub><b>Ruben</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Daltonganger" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://horizzon3507.vercel.app/"><img src="https://avatars.githubusercontent.com/u/148660626?v=4?s=100" width="100px;" alt="Gabriel Rodrigues"/><br /><sub><b>Gabriel Rodrigues</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=horizzon3507" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/jmvbambico"><img src="https://avatars.githubusercontent.com/u/45126068?v=4?s=100" width="100px;" alt="John Michael Vincent Bambico"/><br /><sub><b>John Michael Vincent Bambico</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=jmvbambico" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/mfold111"><img src="https://avatars.githubusercontent.com/u/261528848?v=4?s=100" width="100px;" alt="Molt Founders"/><br /><sub><b>Molt Founders</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mfold111" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://me.mashiro.best/"><img src="https://avatars.githubusercontent.com/u/22992947?v=4?s=100" width="100px;" alt="Muen Yu"/><br /><sub><b>Muen Yu</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=MuenYu" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/NocturnesLK"><img src="https://avatars.githubusercontent.com/u/102891073?v=4?s=100" width="100px;" alt="NocturnesLK"/><br /><sub><b>NocturnesLK</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=NocturnesLK" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="http://riccardosallusti.it/"><img src="https://avatars.githubusercontent.com/u/466102?v=4?s=100" width="100px;" alt="Riccardo Sallusti"/><br /><sub><b>Riccardo Sallusti</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=rizal72" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Yusyuriv"><img src="https://avatars.githubusercontent.com/u/3993179?v=4?s=100" width="100px;" alt="Yan Li"/><br /><sub><b>Yan Li</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Yusyuriv" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/nghyane"><img src="https://avatars.githubusercontent.com/u/59473462?v=4?s=100" width="100px;" alt="Hoàng Văn Anh Nghĩa"/><br /><sub><b>Hoàng Văn Anh Nghĩa</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=nghyane" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Jyers"><img src="https://avatars.githubusercontent.com/u/76993396?v=4?s=100" width="100px;" alt="Jacob Myers"/><br /><sub><b>Jacob Myers</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Jyers" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/kassieclaire"><img src="https://avatars.githubusercontent.com/u/59930829?v=4?s=100" width="100px;" alt="Kassie Povinelli"/><br /><sub><b>Kassie Povinelli</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=kassieclaire" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/KyleHilliard"><img src="https://avatars.githubusercontent.com/u/178682772?v=4?s=100" width="100px;" alt="KyleHilliard"/><br /><sub><b>KyleHilliard</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=KyleHilliard" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/j5hjun"><img src="https://avatars.githubusercontent.com/u/169322508?v=4?s=100" width="100px;" alt="j5hjun"/><br /><sub><b>j5hjun</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=j5hjun" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/marcFernandez"><img src="https://avatars.githubusercontent.com/u/32362792?v=4?s=100" width="100px;" alt="marcFernandez"/><br /><sub><b>marcFernandez</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=marcFernandez" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/mister-test"><img src="https://avatars.githubusercontent.com/u/212316706?v=4?s=100" width="100px;" alt="mister-test"/><br /><sub><b>mister-test</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mister-test" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/n24q02m"><img src="https://avatars.githubusercontent.com/u/135627235?v=4?s=100" width="100px;" alt="n24q02m"/><br /><sub><b>n24q02m</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=n24q02m" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/oribarilan"><img src="https://avatars.githubusercontent.com/u/8760762?v=4?s=100" width="100px;" alt="oribi"/><br /><sub><b>oribi</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=oribarilan" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/pelidan"><img src="https://avatars.githubusercontent.com/u/45832535?v=4?s=100" width="100px;" alt="pelidan"/><br /><sub><b>pelidan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=pelidan" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/xLillium"><img src="https://avatars.githubusercontent.com/u/16964936?v=4?s=100" width="100px;" alt="xLillium"/><br /><sub><b>xLillium</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=xLillium" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/CoolZxp"><img src="https://avatars.githubusercontent.com/u/54017765?v=4?s=100" width="100px;" alt="⁢4.435km/s"/><br /><sub><b>⁢4.435km/s</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=CoolZxp" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/drindr"><img src="https://avatars.githubusercontent.com/u/34709601?v=4?s=100" width="100px;" alt="Drin"/><br /><sub><b>Drin</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=drindr" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://hzu.lol/"><img src="https://avatars.githubusercontent.com/u/42469039?v=4?s=100" width="100px;" alt="Hakim Zulkufli"/><br /><sub><b>Hakim Zulkufli</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=hakimzulkufli" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://bit.ly/2N1ynXZ"><img src="https://avatars.githubusercontent.com/u/14874913?v=4?s=100" width="100px;" alt="Simon Klakegg"/><br /><sub><b>Simon Klakegg</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=sklakegg" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/sudorest"><img src="https://avatars.githubusercontent.com/u/214225921?v=4?s=100" width="100px;" alt="Kiwi"/><br /><sub><b>Kiwi</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=sudorest" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://trade.xyz/?ref=BZ1RJRXWO"><img src="https://avatars.githubusercontent.com/u/7317522?v=4?s=100" width="100px;" alt="Raxxoor"/><br /><sub><b>Raxxoor</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=dhaern" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/nyanyani"><img src="https://avatars.githubusercontent.com/u/11475482?v=4?s=100" width="100px;" alt="nyanyani"/><br /><sub><b>nyanyani</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=nyanyani" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://nettee.io/"><img src="https://avatars.githubusercontent.com/u/3953668?v=4?s=100" width="100px;" alt="nettee"/><br /><sub><b>nettee</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=nettee" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/atomlink-ye"><img src="https://avatars.githubusercontent.com/u/48194045?v=4?s=100" width="100px;" alt="Link"/><br /><sub><b>Link</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=atomlink-ye" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/blaszewski"><img src="https://avatars.githubusercontent.com/u/14119531?v=4?s=100" width="100px;" alt="Bartosz Łaszewski"/><br /><sub><b>Bartosz Łaszewski</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=blaszewski" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/huilang021x"><img src="https://avatars.githubusercontent.com/u/77293911?v=4?s=100" width="100px;" alt="huilang021x"/><br /><sub><b>huilang021x</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=huilang021x" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/dkovacevic15"><img src="https://avatars.githubusercontent.com/u/24757821?v=4?s=100" width="100px;" alt="Dusan Kovacevic"/><br /><sub><b>Dusan Kovacevic</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=dkovacevic15" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/jwcrystal"><img src="https://avatars.githubusercontent.com/u/121911854?v=4?s=100" width="100px;" alt="jwcrystal"/><br /><sub><b>jwcrystal</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=jwcrystal" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://zenstudio.cv/"><img src="https://avatars.githubusercontent.com/u/10528635?v=4?s=100" width="100px;" alt="Nguyen Canh Toan"/><br /><sub><b>Nguyen Canh Toan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ZenStudioLab" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/tom-dyar"><img src="https://avatars.githubusercontent.com/u/8899513?v=4?s=100" width="100px;" alt="Thomas Dyar"/><br /><sub><b>Thomas Dyar</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=tom-dyar" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/zuuky"><img src="https://avatars.githubusercontent.com/u/6713415?v=4?s=100" width="100px;" alt="zero"/><br /><sub><b>zero</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=zuuky" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/DenisBalan"><img src="https://avatars.githubusercontent.com/u/33955091?v=4?s=100" width="100px;" alt="Denis Balan"/><br /><sub><b>Denis Balan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=DenisBalan" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/gustavocaiano"><img src="https://avatars.githubusercontent.com/u/104129313?v=4?s=100" width="100px;" alt="Gustavo Caiano"/><br /><sub><b>Gustavo Caiano</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=gustavocaiano" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ThomasMldr"><img src="https://avatars.githubusercontent.com/u/6631765?v=4?s=100" width="100px;" alt="Thomas Mulder"/><br /><sub><b>Thomas Mulder</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ThomasMldr" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/maou-shonen"><img src="https://avatars.githubusercontent.com/u/22576780?v=4?s=100" width="100px;" alt="魔王少年(maou shonen)"/><br /><sub><b>魔王少年(maou shonen)</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=maou-shonen" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/jelasin"><img src="https://avatars.githubusercontent.com/u/97788570?v=4?s=100" width="100px;" alt="  Jelasin"/><br /><sub><b>  Jelasin</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=jelasin" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/hannespr"><img src="https://avatars.githubusercontent.com/u/40021505?v=4?s=100" width="100px;" alt="Hannes"/><br /><sub><b>Hannes</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=hannespr" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://qwtoe.github.io/"><img src="https://avatars.githubusercontent.com/u/36733893?v=4?s=100" width="100px;" alt="mooozfxs"/><br /><sub><b>mooozfxs</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=qwtoe" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/zackslash"><img src="https://avatars.githubusercontent.com/u/2040617?v=4?s=100" width="100px;" alt="Luke Hines"/><br /><sub><b>Luke Hines</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=zackslash" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/andrewylies"><img src="https://avatars.githubusercontent.com/u/103019336?v=4?s=100" width="100px;" alt="m.seomoon"/><br /><sub><b>m.seomoon</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=andrewylies" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/yolo2h"><img src="https://avatars.githubusercontent.com/u/10754850?v=4?s=100" width="100px;" alt="Yolo"/><br /><sub><b>Yolo</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=yolo2h" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/xinxingi"><img src="https://avatars.githubusercontent.com/u/49302071?v=4?s=100" width="100px;" alt="XinXing"/><br /><sub><b>XinXing</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=xinxingi" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/eltociear"><img src="https://avatars.githubusercontent.com/u/22633385?v=4?s=100" width="100px;" alt="Ikko Eltociear Ashimine"/><br /><sub><b>Ikko Eltociear Ashimine</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=eltociear" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/dev-wantap"><img src="https://avatars.githubusercontent.com/u/69743540?v=4?s=100" width="100px;" alt="GWANWOO KIM"/><br /><sub><b>GWANWOO KIM</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=dev-wantap" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/OmerFarukOruc"><img src="https://avatars.githubusercontent.com/u/7347742?v=4?s=100" width="100px;" alt="Omer Faruk Oruc"/><br /><sub><b>Omer Faruk Oruc</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=OmerFarukOruc" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://khallaf.uk/"><img src="https://avatars.githubusercontent.com/u/51155980?v=4?s=100" width="100px;" alt="Omar Mohamed Khallaf"/><br /><sub><b>Omar Mohamed Khallaf</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=omar-mohamed-khallaf" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Qesire"><img src="https://avatars.githubusercontent.com/u/102657430?v=4?s=100" width="100px;" alt="Knowingthesea_Qesire"/><br /><sub><b>Knowingthesea_Qesire</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Qesire" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="http://www.flyinghail.net/"><img src="https://avatars.githubusercontent.com/u/157430?v=4?s=100" width="100px;" alt="FENG Hao"/><br /><sub><b>FENG Hao</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=flyinghail" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/smatheusblu"><img src="https://avatars.githubusercontent.com/u/5666794?v=4?s=100" width="100px;" alt="Matheus Nogueira Silveira"/><br /><sub><b>Matheus Nogueira Silveira</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=smatheusblu" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/sktr"><img src="https://avatars.githubusercontent.com/u/44969514?v=4?s=100" width="100px;" alt="sktr"/><br /><sub><b>sktr</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=sktr" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/bobbyunknown"><img src="https://avatars.githubusercontent.com/u/62272380?v=4?s=100" width="100px;" alt="Insomnia"/><br /><sub><b>Insomnia</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=bobbyunknown" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/andrescastane"><img src="https://avatars.githubusercontent.com/u/13487870?v=4?s=100" width="100px;" alt="Andres Castañeda"/><br /><sub><b>Andres Castañeda</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=andrescastane" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://zaradacht.com/"><img src="https://avatars.githubusercontent.com/u/24251016?v=4?s=100" width="100px;" alt="Zaradacht Taifour (Zack)"/><br /><sub><b>Zaradacht Taifour (Zack)</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Zaradacht" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/fslse"><img src="https://avatars.githubusercontent.com/u/90545544?v=4?s=100" width="100px;" alt="fslse"/><br /><sub><b>fslse</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=fslse" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/linze0721"><img src="https://avatars.githubusercontent.com/u/178997622?v=4?s=100" width="100px;" alt="萧瑟"/><br /><sub><b>萧瑟</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=linze0721" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/SisyphusZheng"><img src="https://avatars.githubusercontent.com/u/146103794?v=4?s=100" width="100px;" alt="Zhi"/><br /><sub><b>Zhi</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=SisyphusZheng" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/824156793"><img src="https://avatars.githubusercontent.com/u/19755784?v=4?s=100" width="100px;" alt="lilili"/><br /><sub><b>lilili</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=824156793" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="http://mikehenke.com/"><img src="https://avatars.githubusercontent.com/u/119844?v=4?s=100" width="100px;" alt="Mike Henke"/><br /><sub><b>Mike Henke</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mhenke" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/imVinayPandya"><img src="https://avatars.githubusercontent.com/u/5011197?v=4?s=100" width="100px;" alt="Vinay Pandya"/><br /><sub><b>Vinay Pandya</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=imVinayPandya" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/s-shank"><img src="https://avatars.githubusercontent.com/u/241541918?v=4?s=100" width="100px;" alt="Shank"/><br /><sub><b>Shank</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=s-shank" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://rgutzen.github.io/"><img src="https://avatars.githubusercontent.com/u/16289604?v=4?s=100" width="100px;" alt="Robin Gutzen"/><br /><sub><b>Robin Gutzen</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=rgutzen" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/dragon-Elec"><img src="https://avatars.githubusercontent.com/u/197374270?v=4?s=100" width="100px;" alt="Yash"/><br /><sub><b>Yash</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=dragon-Elec" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Jiajun0413"><img src="https://avatars.githubusercontent.com/u/184531967?v=4?s=100" width="100px;" alt="Liu Jiajun"/><br /><sub><b>Liu Jiajun</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Jiajun0413" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/umi008"><img src="https://avatars.githubusercontent.com/u/200843810?v=4?s=100" width="100px;" alt="Ulises Millán"/><br /><sub><b>Ulises Millán</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=umi008" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/HighColdHC"><img src="https://avatars.githubusercontent.com/u/35870222?v=4?s=100" width="100px;" alt="HighColdHC"/><br /><sub><b>HighColdHC</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=HighColdHC" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://hardcore.engineer/about"><img src="https://avatars.githubusercontent.com/u/401815?v=4?s=100" width="100px;" alt="Stephan Schielke"/><br /><sub><b>Stephan Schielke</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=stephanschielke" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/DanMaly"><img src="https://avatars.githubusercontent.com/u/69809112?v=4?s=100" width="100px;" alt="Daniel Maly"/><br /><sub><b>Daniel Maly</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=DanMaly" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Chewji9875"><img src="https://avatars.githubusercontent.com/u/126886556?v=4?s=100" width="100px;" alt="Chewji"/><br /><sub><b>Chewji</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Chewji9875" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/DanielMaly"><img src="https://avatars.githubusercontent.com/u/1443921?v=4?s=100" width="100px;" alt="Daniel Maly"/><br /><sub><b>Daniel Maly</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=DanielMaly" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://giuseppebellamacina.com/"><img src="https://avatars.githubusercontent.com/u/102151655?v=4?s=100" width="100px;" alt="Giuseppe Bellamacina"/><br /><sub><b>Giuseppe Bellamacina</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=GiuseppeBellamacina" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Zhanyuanium"><img src="https://avatars.githubusercontent.com/u/92024923?v=4?s=100" width="100px;" alt="Zhanyuanium"/><br /><sub><b>Zhanyuanium</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Zhanyuanium" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/kaze-gif"><img src="https://avatars.githubusercontent.com/u/114116466?v=4?s=100" width="100px;" alt="かぜ"/><br /><sub><b>かぜ</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=kaze-gif" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/tsankotsanev"><img src="https://avatars.githubusercontent.com/u/76694544?v=4?s=100" width="100px;" alt="Tsanko Tsanev"/><br /><sub><b>Tsanko Tsanev</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=tsankotsanev" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/shixi-li"><img src="https://avatars.githubusercontent.com/u/40780706?v=4?s=100" width="100px;" alt="cyril"/><br /><sub><b>cyril</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=shixi-li" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/pmolinal"><img src="https://avatars.githubusercontent.com/u/1817596?v=4?s=100" width="100px;" alt="Patricio Molina"/><br /><sub><b>Patricio Molina</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=pmolinal" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/vinilouz"><img src="https://avatars.githubusercontent.com/u/20116132?v=4?s=100" width="100px;" alt="vinilouz"/><br /><sub><b>vinilouz</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=vinilouz" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/MyGO-Mujica"><img src="https://avatars.githubusercontent.com/u/190353468?v=4?s=100" width="100px;" alt="Homura"/><br /><sub><b>Homura</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=MyGO-Mujica" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://major.io/"><img src="https://avatars.githubusercontent.com/u/89910?v=4?s=100" width="100px;" alt="Major Hayden"/><br /><sub><b>Major Hayden</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=major" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/FrancoStino"><img src="https://avatars.githubusercontent.com/u/32127923?v=4?s=100" width="100px;" alt="Davide Ladisa"/><br /><sub><b>Davide Ladisa</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=FrancoStino" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Max-Null"><img src="https://avatars.githubusercontent.com/u/24647158?v=4?s=100" width="100px;" alt="Max-Null"/><br /><sub><b>Max-Null</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Max-Null" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/brucemead"><img src="https://avatars.githubusercontent.com/u/5895525?v=4?s=100" width="100px;" alt="Bruce"/><br /><sub><b>Bruce</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=brucemead" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/lih54767-coder"><img src="https://avatars.githubusercontent.com/u/271720354?v=4?s=100" width="100px;" alt="zhaohaofan"/><br /><sub><b>zhaohaofan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=lih54767-coder" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/adevwithpurpose"><img src="https://avatars.githubusercontent.com/u/197252873?v=4?s=100" width="100px;" alt="adevwithpurpose"/><br /><sub><b>adevwithpurpose</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=adevwithpurpose" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://space.bilibili.com/67279156"><img src="https://avatars.githubusercontent.com/u/26923626?v=4?s=100" width="100px;" alt="Gold John King"/><br /><sub><b>Gold John King</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=GoldJohnKing" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/pxmpsdev"><img src="https://avatars.githubusercontent.com/u/180872771?v=4?s=100" width="100px;" alt="pxmps"/><br /><sub><b>pxmps</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=pxmpsdev" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/raphaelwdrf"><img src="https://avatars.githubusercontent.com/u/61286068?v=4?s=100" width="100px;" alt="raphaelwdrf"/><br /><sub><b>raphaelwdrf</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=raphaelwdrf" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/KomeijiReimu"><img src="https://avatars.githubusercontent.com/u/118449321?v=4?s=100" width="100px;" alt="Brant"/><br /><sub><b>Brant</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=KomeijiReimu" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ermanhavuc"><img src="https://avatars.githubusercontent.com/u/29822518?v=4?s=100" width="100px;" alt="Erman HAVUÇ"/><br /><sub><b>Erman HAVUÇ</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ermanhavuc" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/HeZ2z"><img src="https://avatars.githubusercontent.com/u/142383180?v=4?s=100" width="100px;" alt="HeZzz"/><br /><sub><b>HeZzz</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=HeZ2z" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Qiaoyi-Li"><img src="https://avatars.githubusercontent.com/u/76148131?v=4?s=100" width="100px;" alt="Qiaoyi Li"/><br /><sub><b>Qiaoyi Li</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Qiaoyi-Li" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://arpankanwer.ai.studio/"><img src="https://avatars.githubusercontent.com/u/35032317?v=4?s=100" width="100px;" alt="Birarpanjot Singh Kanwer"/><br /><sub><b>Birarpanjot Singh Kanwer</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=arpankanwer" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Iams4kura"><img src="https://avatars.githubusercontent.com/u/126048986?v=4?s=100" width="100px;" alt="s4kura"/><br /><sub><b>s4kura</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Iams4kura" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/zjm54321"><img src="https://avatars.githubusercontent.com/u/20168947?v=4?s=100" width="100px;" alt="落花有意"/><br /><sub><b>落花有意</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=zjm54321" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/JoJohanse"><img src="https://avatars.githubusercontent.com/u/97782983?v=4?s=100" width="100px;" alt="JoJohanse"/><br /><sub><b>JoJohanse</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=JoJohanse" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Alfiegerner"><img src="https://avatars.githubusercontent.com/u/596188?v=4?s=100" width="100px;" alt="Alfiegerner"/><br /><sub><b>Alfiegerner</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Alfiegerner" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/leducmaxime"><img src="https://avatars.githubusercontent.com/u/37900355?v=4?s=100" width="100px;" alt="Maxime Leduc"/><br /><sub><b>Maxime Leduc</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=leducmaxime" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/vmvarela"><img src="https://avatars.githubusercontent.com/u/11040851?v=4?s=100" width="100px;" alt="Victor M. Varela"/><br /><sub><b>Victor M. Varela</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=vmvarela" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/gitslim"><img src="https://avatars.githubusercontent.com/u/24612825?v=4?s=100" width="100px;" alt="gitslim"/><br /><sub><b>gitslim</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=gitslim" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/xiaolf0813"><img src="https://avatars.githubusercontent.com/u/314566924?v=4?s=100" width="100px;" alt="xiaolf0813"/><br /><sub><b>xiaolf0813</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=xiaolf0813" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/BaconDroid"><img src="https://avatars.githubusercontent.com/u/11067111?v=4?s=100" width="100px;" alt="BaconDroid"/><br /><sub><b>BaconDroid</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=BaconDroid" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://sprightly-strudel-e1f939.netlify.app/"><img src="https://avatars.githubusercontent.com/u/277080233?v=4?s=100" width="100px;" alt="Enoch"/><br /><sub><b>Enoch</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=bferanmi806-sketch" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/mxalbert1996"><img src="https://avatars.githubusercontent.com/u/9391933?v=4?s=100" width="100px;" alt="Albert Chang"/><br /><sub><b>Albert Chang</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mxalbert1996" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Aveer"><img src="https://avatars.githubusercontent.com/u/84144527?v=4?s=100" width="100px;" alt="Aveer"/><br /><sub><b>Aveer</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Aveer" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Amm1rr"><img src="https://avatars.githubusercontent.com/u/480468?v=4?s=100" width="100px;" alt="Mohammad"/><br /><sub><b>Mohammad</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Amm1rr" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/kumar-shivang"><img src="https://avatars.githubusercontent.com/u/89011717?v=4?s=100" width="100px;" alt="Shivang Kumar"/><br /><sub><b>Shivang Kumar</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=kumar-shivang" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ScoFan-official"><img src="https://avatars.githubusercontent.com/u/137064417?v=4?s=100" width="100px;" alt="ScoFan-official"/><br /><sub><b>ScoFan-official</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ScoFan-official" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://www.littlelyon.com/"><img src="https://avatars.githubusercontent.com/u/6328186?v=4?s=100" width="100px;" alt="Haoliang Wu"/><br /><sub><b>Haoliang Wu</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=haoliangwu" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://guanbear.com/"><img src="https://avatars.githubusercontent.com/u/11829005?v=4?s=100" width="100px;" alt="GuanBear"/><br /><sub><b>GuanBear</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=guanbear" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ShoelaceMan"><img src="https://avatars.githubusercontent.com/u/9676844?v=4?s=100" width="100px;" alt="Trent Arcuri"/><br /><sub><b>Trent Arcuri</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ShoelaceMan" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/expnn"><img src="https://avatars.githubusercontent.com/u/18525479?v=4?s=100" width="100px;" alt="expnn"/><br /><sub><b>expnn</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=expnn" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/wirsbf"><img src="https://avatars.githubusercontent.com/u/144008530?v=4?s=100" width="100px;" alt="wirsbf"/><br /><sub><b>wirsbf</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=wirsbf" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/maqifrnswa"><img src="https://avatars.githubusercontent.com/u/424153?v=4?s=100" width="100px;" alt="Scott Howard"/><br /><sub><b>Scott Howard</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=maqifrnswa" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ananas-wonders"><img src="https://avatars.githubusercontent.com/u/7282452?v=4?s=100" width="100px;" alt="Ananas"/><br /><sub><b>Ananas</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ananas-wonders" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/jaynis"><img src="https://avatars.githubusercontent.com/u/1553675?v=4?s=100" width="100px;" alt="jaynis"/><br /><sub><b>jaynis</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=jaynis" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/drakeo338"><img src="https://avatars.githubusercontent.com/u/328244157?v=4?s=100" width="100px;" alt="Y.B."/><br /><sub><b>Y.B.</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=drakeo338" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/EmojiPati"><img src="https://avatars.githubusercontent.com/u/49492351?v=4?s=100" width="100px;" alt="pati"/><br /><sub><b>pati</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=EmojiPati" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/unsnow-iac"><img src="https://avatars.githubusercontent.com/u/256081678?v=4?s=100" width="100px;" alt="unsnow-iac"/><br /><sub><b>unsnow-iac</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=unsnow-iac" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/guidan-nick"><img src="https://avatars.githubusercontent.com/u/224735395?v=4?s=100" width="100px;" alt="guidan-nick"/><br /><sub><b>guidan-nick</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=guidan-nick" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://rclb.dev/"><img src="https://avatars.githubusercontent.com/u/856570?v=4?s=100" width="100px;" alt="Rodrigo Belem"/><br /><sub><b>Rodrigo Belem</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=rbelem" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://mustbethecode.com/"><img src="https://avatars.githubusercontent.com/u/42842700?v=4?s=100" width="100px;" alt="GWA"/><br /><sub><b>GWA</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mustbethecode" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/lancew"><img src="https://avatars.githubusercontent.com/u/11627?v=4?s=100" width="100px;" alt="Lance Wicks"/><br /><sub><b>Lance Wicks</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=lancew" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://incerry.cnblogs.com/"><img src="https://avatars.githubusercontent.com/u/36690780?v=4?s=100" width="100px;" alt="InCerryGit"/><br /><sub><b>InCerryGit</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=InCerryGit" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/doublepi123"><img src="https://avatars.githubusercontent.com/u/54027436?v=4?s=100" width="100px;" alt="doublepi123"/><br /><sub><b>doublepi123</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=doublepi123" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/timothy-cloudopsguy"><img src="https://avatars.githubusercontent.com/u/96697196?v=4?s=100" width="100px;" alt="Timothy"/><br /><sub><b>Timothy</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=timothy-cloudopsguy" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/mwoodson"><img src="https://avatars.githubusercontent.com/u/236828?v=4?s=100" width="100px;" alt="Matt Woodson"/><br /><sub><b>Matt Woodson</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mwoodson" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/caiozizh"><img src="https://avatars.githubusercontent.com/u/244536034?v=4?s=100" width="100px;" alt="caiozizh"/><br /><sub><b>caiozizh</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=caiozizh" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/capyBearista"><img src="https://avatars.githubusercontent.com/u/20227532?v=4?s=100" width="100px;" alt="Arjun Pramanik"/><br /><sub><b>Arjun Pramanik</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=capyBearista" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://gianniscks.github.io/"><img src="https://avatars.githubusercontent.com/u/6207534?v=4?s=100" width="100px;" alt="Giannis Papakostas"/><br /><sub><b>Giannis Papakostas</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=giannisCKS" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Phototonic"><img src="https://avatars.githubusercontent.com/u/35551999?v=4?s=100" width="100px;" alt="Lucas Wright"/><br /><sub><b>Lucas Wright</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Phototonic" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/monsterlag"><img src="https://avatars.githubusercontent.com/u/64719697?v=4?s=100" width="100px;" alt="monsterlag"/><br /><sub><b>monsterlag</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=monsterlag" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/YMoose"><img src="https://avatars.githubusercontent.com/u/42179813?v=4?s=100" width="100px;" alt="YMoose"/><br /><sub><b>YMoose</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=YMoose" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/mv2sa"><img src="https://avatars.githubusercontent.com/u/2573094?v=4?s=100" width="100px;" alt="Marcos Santanna"/><br /><sub><b>Marcos Santanna</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mv2sa" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://codenebula.netlify.app/"><img src="https://avatars.githubusercontent.com/u/121377123?v=4?s=100" width="100px;" alt="CodeNebula"/><br /><sub><b>CodeNebula</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=gaojunran" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/BoysGameStudio"><img src="https://avatars.githubusercontent.com/u/15364305?v=4?s=100" width="100px;" alt="Alan Liu"/><br /><sub><b>Alan Liu</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=BoysGameStudio" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/niheaven"><img src="https://avatars.githubusercontent.com/u/5832170?v=4?s=100" width="100px;" alt="Hsiao-nan Cheung"/><br /><sub><b>Hsiao-nan Cheung</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=niheaven" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/akrhin"><img src="https://avatars.githubusercontent.com/u/17483152?v=4?s=100" width="100px;" alt="akrhin"/><br /><sub><b>akrhin</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=akrhin" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/NowOne"><img src="https://avatars.githubusercontent.com/u/843357?v=4?s=100" width="100px;" alt="NowOne"/><br /><sub><b>NowOne</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=NowOne" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/wsmajt"><img src="https://avatars.githubusercontent.com/u/70204246?v=4?s=100" width="100px;" alt="Kacper Muszyński"/><br /><sub><b>Kacper Muszyński</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=wsmajt" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="http://www.berthojoris.com/"><img src="https://avatars.githubusercontent.com/u/1352912?v=4?s=100" width="100px;" alt="Bertho Joris"/><br /><sub><b>Bertho Joris</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=berthojoris" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/tanishqbaweja"><img src="https://avatars.githubusercontent.com/u/74068132?v=4?s=100" width="100px;" alt="Tanishq"/><br /><sub><b>Tanishq</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=tanishqbaweja" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://x.com/surlymochan"><img src="https://avatars.githubusercontent.com/u/209239467?v=4?s=100" width="100px;" alt="Nick"/><br /><sub><b>Nick</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=surlymochan" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://begenchgeldyev.com/"><img src="https://avatars.githubusercontent.com/u/83501597?v=4?s=100" width="100px;" alt="Begench"/><br /><sub><b>Begench</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=begenchgeldyev" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Jack-mi"><img src="https://avatars.githubusercontent.com/u/38183377?v=4?s=100" width="100px;" alt="下一块巧克力"/><br /><sub><b>下一块巧克力</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Jack-mi" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/vitornp"><img src="https://avatars.githubusercontent.com/u/1016814?v=4?s=100" width="100px;" alt="Vitor de Moraes"/><br /><sub><b>Vitor de Moraes</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=vitornp" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/brixtonpham"><img src="https://avatars.githubusercontent.com/u/117471232?v=4?s=100" width="100px;" alt="Brixton Pham"/><br /><sub><b>Brixton Pham</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=brixtonpham" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/LucasCarballo"><img src="https://avatars.githubusercontent.com/u/51387518?v=4?s=100" width="100px;" alt="Lucas Carballo"/><br /><sub><b>Lucas Carballo</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=LucasCarballo" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/Bel105"><img src="https://avatars.githubusercontent.com/u/280348187?v=4?s=100" width="100px;" alt="Bel105"/><br /><sub><b>Bel105</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=Bel105" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://aghaz.pk/"><img src="https://avatars.githubusercontent.com/u/56648169?v=4?s=100" width="100px;" alt="Arsalan Khan"/><br /><sub><b>Arsalan Khan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=arsalankhan786777" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/ehsan310"><img src="https://avatars.githubusercontent.com/u/9997552?v=4?s=100" width="100px;" alt="Ehsan Golpayegani"/><br /><sub><b>Ehsan Golpayegani</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=ehsan310" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/sarankumar1325"><img src="https://avatars.githubusercontent.com/u/120080287?v=4?s=100" width="100px;" alt="sarankumar"/><br /><sub><b>sarankumar</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=sarankumar1325" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://harnos.app/"><img src="https://avatars.githubusercontent.com/u/81862107?v=4?s=100" width="100px;" alt="Vadim Didenko"/><br /><sub><b>Vadim Didenko</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=mccalpink" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://pinsay.dev/"><img src="https://avatars.githubusercontent.com/u/23304602?v=4?s=100" width="100px;" alt="Moamen Abdulraouf"/><br /><sub><b>Moamen Abdulraouf</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=moamen-ui" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/lumpenop"><img src="https://avatars.githubusercontent.com/u/68418005?v=4?s=100" width="100px;" alt="LUMPEN"/><br /><sub><b>LUMPEN</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=lumpenop" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/tannn86"><img src="https://avatars.githubusercontent.com/u/164230068?v=4?s=100" width="100px;" alt="Nguyen Ngoc Tan"/><br /><sub><b>Nguyen Ngoc Tan</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=tannn86" title="Code">💻</a></td>
      <td align="center" valign="top" width="16.66%"><a href="https://github.com/tumbledseea"><img src="https://avatars.githubusercontent.com/u/121598879?v=4?s=100" width="100px;" alt="Zhang Jing Bin"/><br /><sub><b>Zhang Jing Bin</b></sub></a><br /><a href="https://github.com/alvinunreal/oh-my-opencode-slim/commits?author=tumbledseea" title="Code">💻</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

---

## Hayvan Refahını Desteklemek

Slim ücretsizdir ve MIT lisanslıdır, öyle de kalacaktır. Ödeme yerine, işine yarayan kullanıcılardan hayvan refahını desteklemelerini istiyoruz. Önerilen yardım kuruluşları, çiftliklerde ve kesimhanelerde hayvanların maruz kaldığı en acı verici uygulamalara son vermek için çalışır: düzgün sersemletme olmadan öldürme, ağrı kesici olmadan cerrahi müdahale ve dar alanda hapsetme. Bağışlar doğrudan onlara gider.

- **[Bağış Yapın](https://ohmyopencodeslim.com/donate)**: bölgenizde etkin bir yardım kuruluşunun bağış sayfasını açar.
- **[Tüm kuruluşlar](https://ohmyopencodeslim.com/animals)**: seçenekleri karşılaştırın ve neden seçildiklerini görün.
- **Ticari kullanım**: lisans hiçbir yükümlülük getirmez. Slim'e dayanan şirketlerden yıllık bağış yapmaları rica edilir.

---

## 📄 Lisans

MIT

---
