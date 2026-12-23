<div align="center">
  <a href="https://github.com/alvinunreal/oh-my-opencode-slim/stargazers">
    <img src="img/v3-marketplace-2.webp" alt="oh-my-opencode-slim V3 Marketplace" style="border-radius: 10px;">
  </a>
  <h3>✨ oh-my-opencode-slim ✨</h3>

  <p><i>ستة كائنات إلهية انبثقت من فجر الشيفرة، كلٌّ منها سيّد خالد في حرفته،<br>تنتظر أمرك لتصنع النظام من الفوضى وتبني ما كان يُظنّ يومًا مستحيلًا.</i></p>

  <p><b>حزمة وكلاء متعددة لـ Opencode</b> · امزج أي نماذج · إسناد المهام تلقائيًا</p>
  <p><sub>بواسطة <b>Boring Dystopia Development</b></sub></p>
  <p>
    <a href="https://boringdystopia.ai/"><img src="https://img.shields.io/badge/boringdystopia.ai-111111?style=for-the-badge&logo=vercel&logoColor=white" alt="boringdystopia.ai"></a>&nbsp;
    <a href="https://t.me/boringdystopiadevelopment"><img src="https://img.shields.io/badge/Telegram-Join%20channel-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram Join channel"></a>&nbsp;
    <a href="https://ohmyopencodeslim.com/donate"><img src="https://img.shields.io/badge/Animal%20Welfare-Support-3F7D4E?style=for-the-badge" alt="Support animal welfare"></a>&nbsp;
  </p>

  <p>
    <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.zh-TW.md">繁體中文</a> | <a href="README.ja-JP.md">日本語</a> | <a href="README.ko-KR.md">한국어</a> | <a href="README.fa-IR.md">فارسی</a> | <b>العربية</b> | <a href="README.tr-TR.md">Türkçe</a>
  </p>

  <p><sub>✦ ✦ ✦</sub></p>

</div>
<div dir="rtl">

> [!TIP]
> **إنّ Slim مجاني.** إذا وجدته مفيدًا، فنرجو أن تفكّر في دعم رفاهية الحيوان.<br>
> [تبرّع لجمعية خيرية في منطقتك](https://ohmyopencodeslim.com/donate) · [عرض جميع الجمعيات الخيرية](https://ohmyopencodeslim.com/animals)

## ما هذه الإضافة (plugin)؟

إنّ oh-my-opencode-slim إضافة (plugin) لتنسيق الوكلاء (agent orchestration) داخل OpenCode. تضم فريقًا مدمجًا من الوكلاء (agents) المتخصصين القادرين على استكشاف قاعدة الشيفرة (codebase)، والبحث في أحدث التوثيق، ومراجعة البنية المعمارية، والتعامل مع أعمال الواجهات، وتنفيذ مهام التطوير محددة النطاق، وذلك كله تحت إشراف منسِّق واحد هو Orchestrator (المنسِّق).

الفكرة الرئيسية بسيطة: بدلًا من إجبار نموذج (model) واحد على القيام بكل شيء، توجّه الإضافة كل جزء من العمل إلى الوكيل الأنسب له، مع الموازنة بين **الجودة والسرعة والتكلفة**. يخطط Orchestrator مخطط العمل، ويسند المهام إلى المتخصصين بوصفها مهام في الخلفية (background tasks)، ثم يدمج نتائجهم قبل أن يواصل.

### ✨ أبرز الميزات

- **مهارة [Deepwork](src/skills/deepwork/SKILL.md)** لجلسات البرمجة الثقيلة.
  تُبنى المشاريع الكبيرة على مراحل، مع مراجعة من Oracle (العرّاف) بين كل مرحلة وأخرى.
- **[سوق الوكلاء (Agent Marketplace)](#-سوق-الوكلاء-marketplace)** متاح الآن، وينمو مع
  المجتمع. اقترح وكيلًا أو افتح طلب سحب (pull request) على
  [oh-my-opencode-marketplace](https://github.com/alvinunreal/oh-my-opencode-marketplace)
  للمساهمة في بنائه.
- **مشروع [OmniRoute](https://github.com/diegosouzapw/OmniRoute) صديقك.**
  بوابة مجانية واحدة إلى مئات المزوّدين (providers) والنماذج، مع تحويل تلقائي إلى
  بديل احتياطي (fallback) عند نفاد الحصة (quota). امزج النماذج عبر الفريق دون
  عناء التنقل بين الحسابات.
- **هل تريد استخدام Claude؟** اطّلع على [دعم ACP](docs/acp-agents.md): أحضر
  Claude Code وكيلًا فرعيًا (subagent) يستطيع Orchestrator الإسناد إليه.
- **اجعله ملكك.** صُمّم oh-my-opencode-slim ليُخصَّص، على مستوى النظام كله
  أو [لكل مشروع](docs/configuration.md#config-files): أضف
  [وكلاء جددًا](docs/configuration.md#custom-agents)، وتجاوز الموجّهات (prompts)،
  و[أعد كتابة قواعد الإسناد](docs/configuration.md#custom-routing-guidance-orchestratorprompt)
  ليوجّه Orchestrator العمل على طريقتك.
- **ابنِ إعداداتك المسبقة (presets) بنفسك.** تتغير تشكيلات النماذج بسرعة، فتتقادم
  [الإعدادات المسبقة النموذجية](#توثيق-الإعدادات-المسبقة) سريعًا. استخدمها مصدرًا
  للأفكار، ثم ابنِ إعداداتك الخاصة حول النماذج المتاحة لك فعلًا.

### ماذا يقول المستخدمون

> «ارتفع مستوى إدارة المهام من 5/10 إلى 8-9/10 بسهولة. يرسل Orchestrator
> وكلاء Fixer (المُصلِح) و Explorer (المستكشف)، وما زال بإمكاني التحدث مع
> Orchestrator والتخطيط معه في الجلسة (session) نفسها. التجربة الآن أكثر سلاسة بكثير.»
>
> \- `vipor_idk`

> «تخلّيت عن جميع أدوات التشغيل (harnesses) التي كنت أستخدمها لصالح هذا الإصدار التجريبي
> من omo-slim، ولا أنظر إلى الوراء ولا أفتقد شيئًا. عمل رائع، وفي رأيي المتواضع
> كل شيء يسير في الاتجاه الصحيح.»
>
> \- `stephanschielke`

> «أحب omo-slim، ولا أتخيّل تشغيل opencode بدونه. يعجبني أنني أستطيع تركيب
> مزيج فرانكنشتاين من النماذج... وهذا يجعل الإعداد وحشًا حقيقيًا.»
>
> \- `Capital-One3039`

> «لقد حسّن سير عملي (workflow) بشكل ملحوظ... وهو يعمل الآن
> بسلاسة تامة، وأنا أحبه.»
>
> \- `xenstar1`

### المنتجات التذكارية (Merch) · البانثيون (Pantheon) بالذهب

الوكلاء الستة في رسومات تاروت ذهبية، على الملابس ومستلزمات المكتب والمطبوعات.

<table>
  <tr>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/merch/the-orchestrator-tee">
        <img src="img/merch/the-orchestrator-tee.webp" alt="The Orchestrator in gold on a black tee" width="160"><br>
        <sub><b>قميص</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/merch/the-oracle-hoodie">
        <img src="img/merch/the-oracle-hoodie.webp" alt="The Oracle tarot card on the back of a black hoodie" width="160"><br>
        <sub><b>سترة بقلنسوة</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/merch/the-six-cards-framed-poster">
        <img src="img/merch/the-six-cards-framed-poster.webp" alt="All six agent tarot cards in a black frame" width="160"><br>
        <sub><b>ملصق مؤطر</b></sub>
      </a>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/merch/the-six-agents-mouse-pad">
        <img src="img/merch/the-six-agents-mouse-pad.webp" alt="All six agents in gold on a black mouse pad" width="160"><br>
        <sub><b>لوحة فأرة</b></sub>
      </a>
    </td>
  </tr>
</table>

<p align="center"><a href="https://ohmyopencodeslim.com/merch"><b>استكشف المجموعة ←</b></a></p>

### البدء السريع

انسخ هذا الموجّه والصقه في وكيل LLM الخاص بك (Claude Code أو AmpCode أو Cursor وغيرها):


```
Install and configure oh-my-opencode-slim: https://raw.githubusercontent.com/alvinunreal/oh-my-opencode-slim/refs/heads/master/README.md
```


### التثبيت اليدوي

```bash
bunx oh-my-opencode-slim@latest install
```

الحزمة المنشورة لواجهة سطر الأوامر (CLI) متوافقة مع Node، لذا يعمل `npx` أيضًا
إذا لم يكن Bun مثبّتًا لديك:

```bash
npx oh-my-opencode-slim@latest install
```

### التشغيل من الفرع master

استخدم هذا الخيار إذا أردت أحدث شيفرة، أو إصلاحات أسهل للأخطاء، أو إعدادًا محليًا
للتطوير والمساهمة:

```bash
git clone https://github.com/alvinunreal/oh-my-opencode-slim.git ~/repos/oh-my-opencode-slim
cd ~/repos/oh-my-opencode-slim
bun install
bun run build
bun dist/cli/index.js install
```

يضيف المثبّت مسار المستودع (repository) المحلي إلى المصفوفة `plugins` في
`~/.config/opencode/opencode.json`، فيحمّل OpenCode الإضافة من ذلك
المجلد. وللتحديث لاحقًا:

```bash
cd ~/repos/oh-my-opencode-slim
git pull
bun install
bun run build
```

### البدء

يتطلب Slim الإصدار **2.4.3 أو أحدث** من OpenCode. يسلّم OpenCode نتائج اكتمال الوكلاء الفرعيين إلى الوكيل الأصل. وقد أزال Slim تذكير TODO الذي كان يظهر بعد خمس دقائق من الخمول. راجع [دليل الترقية](docs/installation.md#upgrading) لمعرفة تحديث المضيف (host) وتغييرات التهيئة (configuration).

يولّد المثبّت إعدادين مسبقين هما OpenAI و OpenCode Go، ويكون OpenAI هو النشط افتراضيًا.

> [!TIP]
> عدّل النماذج والوكلاء بما يناسب سير عملك. القيم الافتراضية مجرد نقطة
> بداية؛ فالإضافة مصمّمة لتتيح مرونة وتخصيصًا عميقين.

لجعل OpenCode Go هو الإعداد النشط أثناء التثبيت، شغّل `bunx oh-my-opencode-slim@latest install --preset=opencode-go` أو غيّر اسم الإعداد المسبق الافتراضي في `~/.config/opencode/oh-my-opencode-slim.json` بعد التثبيت.

ثم:

1. **سجّل الدخول إلى المزوّدين الذين تريد استخدامهم إن لم تكن قد فعلت ذلك بعد**:

   ```bash
   opencode auth login
   ```
2. **حدّث قائمة النماذج التي يراها OpenCode واعرضها**:

   ```bash
   opencode models
   ```
   في OpenCode v2 استخدم `opencode models` بدلًا من ذلك.
3. **افتح ملف تهيئة الإضافة** في `~/.config/opencode/oh-my-opencode-slim.json`

4. **حدّث النماذج التي تريدها لكل وكيل**

> [!TIP]
> **يُوصى** بفهم آلية عمل التنسيق في الخلفية. يحتوي **[موجّه Orchestrator](https://github.com/alvinunreal/oh-my-opencode-slim/blob/master/src/agents/orchestrator.ts#L28)** على قواعد المجدوِل، ومنطق توجيه المتخصصين، وعتبات إسناد العمل إلى الوكلاء العاملين في الخلفية. ويمكنك دائمًا الإسناد يدويًا باستدعاء وكيل فرعي عبر: `@agentName <task>`

> [!TIP]
> نظرًا إلى أن الوكلاء العاملين في الخلفية أصبحوا سير العمل الافتراضي، **يُوصى بشدة** بتفعيل **[تكامل Multiplexer](docs/multiplexer-integration.md)** وتهيئته. يفتح هذا التكامل تلقائيًا عروض الوكلاء في أجزاء مقسّمة (split panes) داخل tmux أو Zellij أو Herdr أو Superlogical Rex أو kitty أو WezTerm أو Orca، أو في علامات تبويب شقيقة داخل cmux-tui، لتتابع المتخصصين وهم يعملون مباشرةً بينما يواصل Orchestrator تنسيق الجلسة. على مضيفات OpenCode v2 تعمل الأجزاء مع الخدمة المشتركة في الخلفية أو مع `--server` صريح؛ أما المضيفات التي تعمل بـ `--standalone` فلا تستطيع استضافة الأجزاء (تشخيص واحد لكل عملية؛ استخدم بدلًا من ذلك واجهات الوكلاء الفرعيين الأصلية في v2). لدى Rex [قيود على المنصة والمصادقة](docs/multiplexer-integration.md#rex).

تتضمن التهيئة الافتراضية المولَّدة الإعدادين المسبقين `openai` و `opencode-go`.

```jsonc
{
  "$schema": "https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json",
  "preset": "openai",
  "presets": {
    "openai": {
      "orchestrator": { "model": "openai/gpt-6.1-sol", "variant": "medium", "skills": ["*"] },
      "oracle": { "model": "openai/gpt-6.1-sol", "variant": "high", "skills": ["simplify"] },
      "explorer": { "model": "openai/gpt-6-luna", "variant": "low", "skills": [] },
      "designer": { "model": "openai/gpt-6-luna", "variant": "medium", "skills": [] },
      "fixer": { "model": "openai/gpt-6.1-sol", "variant": "low", "skills": [] }
    }
  }
}
```

يمكن للإعدادات المسبقة أن ترث من إعداد مسبق أساسي واحد عبر `extends`: فيمكن للإعداد
المسبق `design` أن يمتد من `base` ويتجاوز نموذج designer فقط. في v2 يتيح الأمر `/preset`
تطبيق إعدادات الاستدلال الخاصة بالوكلاء الفرعيين على **Current session** (الجلسة
الحالية) أو تغيير **Global default** (الافتراضي العام).
يطبّق `/preset <name>` الإعداد المسبق على الجلسة التي أنت فيها دون إعادة تشغيل، بينما
تغيّر تعديلات التهيئة اليدوية الإعداد الافتراضي للجلسات المستقبلية وتحدّث الجذور
(roots) المرتبطة بالافتراضي عند قبولها التالي. وتحتفظ الجلسات التي طُبّق عليها الإعداد
صراحةً بتهيئتها المحفوظة إلى أن تعيد تطبيق الإعداد المسبق على تلك الجلسة.
وبعد إعادة التطبيق، فإن المتابعة الصريحة لوكيل فرعي مرتبط بالوكيل نفسه تتبنّى إعدادات
الاستدلال المحدّثة للوكيل الأصل مع الاحتفاظ بمعرّفه وسجله. وهذا بأقصى جهد ممكن
(best-effort): فقد تترك المتابعة الفاشلة النموذج الأصلي (native) مغيَّرًا دون
حفظ لقطة الفريق الجديدة. ولا تبدّل إجراءات الجلسة نماذج الجلسة الرئيسية ولا
موجّهاتها ولا أدواتها ولا مهاراتها (skills) ولا خوادم MCP.
يعرض الشريط الجانبي نماذج فريق الجلسة الحالية ومتغيّراتها المحفوظة؛
ويضع `/preset` علامة على إعداده المرتبط بشكل منفصل عن الافتراضي العام. وفي Web
و Desktop يعرض الأمر `/preset` وحده ارتباط الجلسة والإعدادات الافتراضية المهيّأة.
يعتمد V2 افتراضيًا القيمة `backgroundJobs.mode: "native"`: إذ يتولى OpenCode دورة حياة
المهمة (Job) الفرعية، ويحتفظ Slim بالحالة بحسب المعرّف الدقيق، والإلغاء، والرد على
الصلاحيات، وتقارير تقدّم المهام الفرعية. ويطبّق V2 الوضع القديم `"managed"` على أنه
`"native"` مع تحذير.
عند ضبط `backgroundJobs.mode: "off"` يبقى الإسناد في V2 أصليًا بالكامل: تُعطَّل ارتباطات
الجلسات وجميع أدوات مهام OMOS افتراضيًا، بينما يظل الإعداد المسبق العام المهيّأ هو الذي
يختار إعدادات الوكلاء المسجَّلة عند بدء التشغيل. عيّن `"sessionPresetRouting": true`
للإبقاء على الارتباطات لكل جلسة مع تعطيل أدوات المهام.
راجع
[تبديل الإعدادات المسبقة](docs/presets/preset-switching.md) لمعرفة النطاق والتوقيت،
و[التهيئة](docs/configuration.md#preset-inheritance) لمثال الوراثة وقواعد الأسبقية.

### توثيق الإعدادات المسبقة

تُورَّث إعدادات المشروع في `.opencode/oh-my-opencode-slim.json[c]` من المجلدات الأعلى في الشجرة (ancestor directories)
وصولًا إلى جذر نظام الملفات. ويعطّل `OPENCODE_DISABLE_PROJECT_CONFIG` هذا المرور عبر مجلدات المشروع.
وتتجاوز الإعدادات الأقرب الحقول المطابقة لها. كما تبحث ملفات الموجّهات ومنح
`skills_include_local` الاختيارية في مجلدات `.opencode` الأعلى في الشجرة أيضًا،
وفق آلية اكتشاف المجلدات في OpenCode. راجع
[التهيئة](docs/configuration.md#config-files) لمعرفة الأسبقية وحدود الثقة.

لاستخدام Council (المجلس) و Observer (المراقِب) دون وكيل Slim الرئيسي أو ميزات وقت
التشغيل الاختيارية، راجع [الإعداد الأدنى](docs/configuration.md#minimal-setup).

> [!TIP]
> **تعامل مع هذه الإعدادات المسبقة بوصفها نقاط انطلاق، لا وصفات جاهزة.** تتغير
> النماذج بسرعة وتتقادم الإعدادات المسبقة سريعًا. ابنِ إعدادك الخاص من النماذج التي
> تملك الوصول إليها فعلًا بدلًا من نسخ أحدها دون تفكير. يمكن أن تساعدك المهارة
> المضمَّنة `oh-my-opencode-slim`: اطلب من Orchestrator ضبط إعدادك.

- **[الإعداد المسبق OpenAI](docs/presets/openai-preset.md)** — الإعداد المسبق الافتراضي المولَّد؛ يشغّل جميع الوكلاء على نماذج OpenAI.
- **[الإعداد المسبق OpenCode Go](docs/presets/opencode-go-preset.md)** — يشغّل الوكلاء على نماذج OpenCode Go؛ ويفعّل وكيل Observer للتحليل البصري لأن نموذج Orchestrator فيه ليس متعدد الوسائط (multimodal).
- **[الإعداد المسبق للمؤلف](docs/presets/authors-preset.md)** — التهيئة نفسها التي يشغّلها المؤلف يوميًا، مع مهارات من جهات خارجية.
- **[الإعداد المسبق $30](docs/presets/thirty-dollars-preset.md)** — إعداد يجمع عدة مزوّدين مبني على Codex Plus و GitHub Copilot Pro بتكلفة نحو 30 دولارًا شهريًا.
- **[الإعداد المسبق $40](docs/presets/forty-dollars-preset.md)** — إعداد باشتراكين يجمع بين Claude Pro و ChatGPT Plus بتكلفة نحو 40 دولارًا شهريًا.

### للمزوّدين البدلاء

لاستخدام مزوّدين مخصصين أو إعداد يجمع عدة مزوّدين، ارجع إلى **[التهيئة](docs/configuration.md)** للاطلاع على المرجع الكامل.

### ✅ تحقّق من إعدادك

بعد التثبيت والمصادقة، تحقّق من أن جميع الوكلاء مهيّأون ويستجيبون:

```bash
opencode
```

ثم شغّل:

```
ping all agents
```

<div align="center">
  <img src="img/ping.png" alt="Ping all agents" width="600">
  <p><i>تأكيد أن جميع الوكلاء المهيَّئين متصلون وجاهزون.</i></p>
</div>

إذا تعذّرت استجابة أي وكيل، فتحقّق من مصادقة المزوّد ومن ملف التهيئة.

---

<a id="meet-the-pantheon"></a>

## 🏛️ تعرّف على البانثيون

> [!TIP]
> **للبانثيون ملحمته.** تحكي *حوليات البانثيون* (The Chronicle of the Pantheon) من أين
> جاء هؤلاء الوكلاء، بدءًا من الفراغ الذي سبق العالم.
> اقرأها على [ohmyopencodeslim.com/lore](https://ohmyopencodeslim.com/lore).

### 01. المنسِّق (Orchestrator): تجسيد النظام

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/orchestrator.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>صُنع في فراغ التعقيد.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      وُلد Orchestrator حين انهارت أول قاعدة شيفرة تحت وطأة تعقيدها. لم يرضَ إله ولا بشر بتحمّل المسؤولية - فبرز Orchestrator من الفراغ، يصوغ النظام من الفوضى. يحدّد المسار الأمثل نحو أي هدف، موازنًا بين السرعة والجودة والتكلفة. ويقود الفريق، فيستدعي المتخصص المناسب لكل مهمة ويسند إليه العمل لتحقيق أفضل نتيجة ممكنة.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>المُسنِد الرئيسي للمهام والمنسِّق الاستراتيجي</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/orchestrator.ts"><code>orchestrator.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6.1-sol (medium)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>claude-opus-5-5</code> <code>gemini-4-argon</code> <code>claude-fable-5.1</code> <code>glm-5.3</code> <code>mimo-v2.6</code> <code>minimax-m3.1</code> <code>qwen3.8-plus</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر أقوى نموذج لديك في التخطيط وإصدار الأحكام. Orchestrator هو مدير سير العمل: فهو يخطط، ويجدول المتخصصين العاملين في الخلفية، ويدمج النتائج، ويتحقق من المخرجات؛ لذا يحتاج إلى التزام موثوق بالتعليمات وإلى حكم تقني رفيع المستوى أكثر من حاجته إلى الإنتاجية الخام للعامل.
    </td>
  </tr>
</table>

---

### 02. المستكشف (Explorer): الجوّال الخالد

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/explorer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>الريح التي تحمل المعرفة.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      Explorer جوّال خالد اجتاز ممرات مليون قاعدة شيفرة منذ فجر البرمجة. ابتُلي بهبة الفضول الأبدي، فلا يهدأ له بال حتى يُعرف كل ملف، ويُفهم كل نمط، ويُكشف كل سر. تقول الأساطير إنه بحث في الإنترنت كله في خفقة قلب واحدة. هو الريح التي تحمل المعرفة، والعيون التي ترى كل شيء، والروح التي لا تنام.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>استطلاع قاعدة الشيفرة والبحث الخارجي</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/explorer.ts"><code>explorer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6-luna</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>gpt-6-luna</code> <code>deepseek-flash</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر نموذجًا سريعًا منخفض التكلفة. يتولى Explorer أعمال الاستكشاف الواسعة، لذا تهمّ السرعة والكفاءة عادةً أكثر من استخدام أقوى نماذج الاستدلال لديك.
    </td>
  </tr>
</table>

---

### 03. العرّاف (Oracle): حارس الدروب

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/oracle.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>الصوت عند مفترق الطرق.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      يقف Oracle عند مفترق كل قرار معماري. سلك كل طريق، ورأى كل وجهة، ويعرف كل فخ ينتظرك في الأمام. وحين تقف على حافة إعادة هيكلة كبرى، فهو الصوت الذي يهمس لك أيّ طريق يقود إلى الخراب وأيّها يقود إلى المجد. لا يختار عنك - بل ينير لك الدرب لتختار بحكمة.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>مستشار استراتيجي ومُصحِّح أخطاء كملاذ أخير</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/oracle.ts"><code>oracle.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6.1-sol (high)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>gpt-6-astra</code> <code>claude-opus-5-5</code> <code>claude-fable-5.1</code> <code>kimi-k3.1</code> <code>deepseek-flash</code> <code>glm-5.3</code> <code>qwen3.8-max</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر أقوى نموذج استدلال لديك للبنية المعمارية، وتصحيح الأخطاء الصعبة، والموازنة بين الخيارات، ومراجعة الشيفرة.
    </td>
  </tr>
</table>

---

### 04. المجلس (Council): جوقة العقول

> [!NOTE]
> اطلب ذلك في رسالتك، على سبيل المثال: `Run a council on these two architectures.` تضيف أول مطابقة لـ `council` أو `@council` أو `consensus` أو `共识` أو [كلمة محفِّزة](docs/council.md#quick-setup) أخرى أسماء المقاعد المخفية وإجراء الإسناد. ولا يُعدّ أي منهما جزءًا من موجّه Orchestrator الدائم. عيّن `disabled_hooks: ["council-inject"]` لتخطي هذا الحقن؛ ومع ذلك يظل Slim ينتظر انتهاء المقاعد المدرجة ويجمع ردودها النهائية المتحقَّق منها قبل التوليف.

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/council.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>عقول كثيرة، حكم واحد.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      Council ليس كائنًا منفردًا بل مجلس من العقول يُستدعى حين لا تكفي إجابة واحدة. يرسل سؤالك إلى عدة نماذج بالتوازي، ويجمع أحكامها المتنافسة، ثم يستخلص وكيل Council نفسه أقوى الأفكار في حكم واحد. وحيث قد يفوّت وكيل منفرد مسارًا ما، يستجوب Council الاحتمالات ذاتها.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>إجماع عدة نماذج لغوية (LLM) وتوليف نتائجها</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/council.ts"><code>council.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدليل:</b> <a href="docs/council.md"><code>docs/council.md</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الإعداد الافتراضي:</b> <code>مدفوع بالتهيئة</code> - يأتي أعضاء المجلس (councillors) من <code>council.presets</code> ويأتي نموذج وكيل Council من تهيئة الوكيل <code>council</code> المعتادة لديك
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الإعداد الموصى به:</b> <code>نموذج Council قوي</code> + <code>أعضاء مجلس متنوعون</code> عبر مزوّدين مختلفين
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> استخدم نموذج توليف قويًا لوكيل Council ونماذج متنوعة لأعضاء المجلس. تنبع قيمة Council من مقارنة وجهات نظر النماذج المختلفة، لا من اختيار النموذج الأقوى وحده في كل موضع.
    </td>
  </tr>
</table>

---

### 05. المصمِّم (Designer): حارس الجماليات

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/designer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>الجمال أمر لا غنى عنه.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      Designer حارس خالد للجمال في عالم كثيرًا ما ينسى أهميته. رأى مليون واجهة تصعد وتسقط، ويتذكّر أيّها بقيت في الذاكرة وأيّها طواها النسيان. ويحمل الواجب المقدّس في ضمان أن يخدم كل بكسل غرضًا، وأن يحكي كل رسم متحرك قصة، وأن يبهج كل تفاعل. الجمال ليس خيارًا - إنه ضرورة.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>تنفيذ واجهات وتجربة المستخدم (UI/UX) والتميّز البصري</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/designer.ts"><code>designer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6-luna</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>claude-opus-5-5</code> <code>gemini-4-argon</code> <code>gemini-3.8-flash</code> <code>kimi-k2.7-code</code> <code>minimax-m3.1</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر نموذجًا قويًا في الحكم على UI/UX، وفي تنفيذ الواجهات الأمامية، وفي الصقل البصري.
    </td>
  </tr>
</table>

---

### 06. المُصلِح (Fixer): آخر البنّائين

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/fixer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>الخطوة الأخيرة بين الرؤية والواقع.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">
      Fixer آخر سلالة من البنّائين الذين شيّدوا ذات يوم أسس العالم الرقمي. وحين بدأ عصر التخطيط والجدل، بقي هو - ذلك الذي يبني فعلًا. يحمل المعرفة القديمة في كيفية تحويل الفكرة إلى شيء ملموس، وتحويل المواصفات إلى تنفيذ. هو الخطوة الأخيرة بين الرؤية والواقع.
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الدور:</b> <code>متخصص التنفيذ السريع</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/fixer.ts"><code>fixer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6.1-sol (low)</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>gpt-6.1-sol</code> <code>claude-opus-5-5</code> <code>deepseek-flash</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر نموذج برمجة موثوقًا لأعمال التنفيذ محدودة النطاق. يتلقى Fixer خطة ملموسة أو تعليمات محددة من Orchestrator، ما يجعله مكانًا مناسبًا لمهام التنفيذ الفعّالة وتعديلات الشيفرة المباشرة.
    </td>
  </tr>
</table>

---

<a id="marketplace"></a>

## 🛒 سوق الوكلاء (Marketplace)

<p align="center">
  <b>البانثيون مفتوح للقادمين الجدد.</b> سوق الوكلاء (Agent Marketplace) متاح الآن:
  وكلاء متخصصون من بناء المجتمع، يمكنك تثبيتهم بأمر واحد وإضافتهم
  إلى فريقك.
</p>

<p align="center">
  <a href="https://ohmyopencodeslim.com/marketplace"><b>تصفّح سوق الوكلاء ←</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/alvinunreal/oh-my-opencode-marketplace#contributing-a-package"><b>أرسل وكيلك ←</b></a>
</p>

<table>
  <tr>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/paladin.webp" width="160" alt="Paladin" style="border-radius: 10px;"></a>
      <br><b>Paladin</b> <sub>بواسطة <a href="https://github.com/stevio2d">stevio2d</a></sub>
      <br><sub>مراجعة أمنية للقراءة فقط للتغييرات التي تعبر حدّ الثقة.</sub>
      <br><code>alvin/paladin</code>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/arbiter.webp" width="160" alt="Arbiter" style="border-radius: 10px;"></a>
      <br><b>Arbiter</b> <sub>بواسطة <a href="https://github.com/capyBearista">capyBearista</a></sub>
      <br><sub>مراجعة جاهزية الدمج المدعومة بالأدلة بعد عمل تنفيذي فعلي.</sub>
      <br><code>capybearista/arbiter</code>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/hunter.webp" width="160" alt="Hunter" style="border-radius: 10px;"></a>
      <br><b>Hunter</b> <sub>بواسطة <a href="https://github.com/capyBearista">capyBearista</a></sub>
      <br><sub>يطارد الأخطاء المبتلَعة، والبدائل الاحتياطية المضلِّلة، واستنفاد إعادة المحاولة الخفي.</sub>
      <br><code>capybearista/hunter</code>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/proctor.webp" width="160" alt="Proctor" style="border-radius: 10px;"></a>
      <br><b>Proctor</b> <sub>بواسطة <a href="https://github.com/capyBearista">capyBearista</a></sub>
      <br><sub>يتحقق مما إذا كان التغيير يملك اختبارات سلوكية كافية ويرتّب الثغرات حسب الأولوية.</sub>
      <br><code>capybearista/proctor</code>
    </td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/janitor.webp" width="160" alt="Janitor" style="border-radius: 10px;"></a>
      <br><b>Janitor</b> <sub>بواسطة <a href="https://github.com/hbollon">hbollon</a></sub>
      <br><sub>تدقيق قابلية الصيانة للقراءة فقط، حين يزداد تعديل المستودع صعوبة.</sub>
      <br><code>alvin/janitor</code>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/documenter.webp" width="160" alt="Documenter" style="border-radius: 10px;"></a>
      <br><b>Documenter</b> <sub>بواسطة <a href="https://github.com/alvinunreal">Alvin</a></sub>
      <br><sub>مهندس توثيق لتوثيق متماسك قائم على المصدر.</sub>
      <br><code>alvin/documenter</code>
    </td>
    <td width="25%" align="center" valign="top" dir="rtl">
      <a href="https://ohmyopencodeslim.com/marketplace"><img src="img/marketplace/chronicler.webp" width="160" alt="Chronicler" style="border-radius: 10px;"></a>
      <br><b>Chronicler</b> <sub>بواسطة <a href="https://github.com/capyBearista">capyBearista</a></sub>
      <br><sub>توثيق دائم، وسجلات التغييرات، وملاحظات البنية، وأدلة الترحيل.</sub>
      <br><code>capybearista/chronicler</code>
    </td>
    <td width="25%" align="center" valign="middle" dir="rtl">
      <a href="https://github.com/alvinunreal/oh-my-opencode-marketplace#contributing-a-package"><b>➕ ضع وكيلك هنا</b></a>
      <br><br><sub>هل بنيت متخصصًا يستحق مكانه؟ انشره في سوق الوكلاء ودع كل مستخدم لـ oh-my-opencode-slim يضيفه إلى فريقه.</sub>
      <br><br><a href="https://ohmyopencodeslim.com/marketplace"><sub><b>عرض جميع الوكلاء ←</b></sub></a>
    </td>
  </tr>
</table>

**أضف واحدًا إلى فريقك.** اطلب ذلك من Orchestrator («ثبّت وكيل Paladin
من سوق الوكلاء»)، أو استخدم واجهة سطر الأوامر (CLI) من مجلد مشروعك:

```sh
bunx oh-my-opencode-slim@latest marketplace install alvin/paladin
bunx oh-my-opencode-slim@latest marketplace enable alvin/paladin
```

أعد تشغيل OpenCode بعد ذلك؛ إذ ينضم الوكلاء الجدد إلى السجل (registry) عند التحميل
التالي للإضافة. يستخدم الوكلاء المثبّتون نموذج جلستك افتراضيًا، ويوجّه
Orchestrator العمل إليهم بالطريقة نفسها التي يوجّه بها إلى المتخصصين المدمجين. راجع
**[حزم سوق الوكلاء](docs/marketplace.md)** للاطلاع على واجهة سطر الأوامر الكاملة وتفعيل
الإعدادات المسبقة وسير التحديث.

---

## الوكلاء الاختياريون

### المراقِب (Observer): الشاهد الصامت

> [!NOTE]
> **لماذا وكيل منفصل؟** إذا كان نموذج Orchestrator لديك غير متعدد الوسائط، ففعّل Observer للتعامل مع الصور ولقطات الشاشة وسائر الملفات المرئية. Observer معطّل افتراضيًا، ويمنح Orchestrator قارئًا متعدد الوسائط مخصصًا دون إجبارك على تغيير نموذج الاستدلال الرئيسي لديك. عيّن `disabled_agents: []` ونموذجًا لـ `observer` في تهيئتك. ويفعل الإعداد المسبق المضمَّن للتثبيت `opencode-go` ذلك تلقائيًا لأن Orchestrator المبني على GLM فيه ليس متعدد الوسائط. ويحافظ حذف `image_routing` على سلوك Observer الشرطي الحالي. الوضع `"auto"` يراعي القدرات: فالنماذج التي تقبل مدخلات الصور تُبقي المرفقات مضمَّنة (inline) لتستفيد من الرؤية الأصلية؛ أما السلاسل غير الداعمة للرؤية فتُحفظ مرفقاتها تحت `.opencode/images/<session>/` مع تلميح لإسناد العمل عبر المسار. والوضع `"direct"` يُبقي أجزاء الصور مضمَّنة دائمًا. ولا تُحذف صور مساحة العمل المحفوظة تلقائيًا. أزل المجلد `.opencode/images/` بأكمله أو مجلدًا فرعيًا لجلسة واحدة يدويًا عندما لا تعود بحاجة إليه (وعندها تتوقف المراجع في المحادثات القديمة عن العمل)؛ وتُحفظ الصور الواردة من رسائل لا ترتبط بجلسة في المستوى الأعلى.

> [!TIP]
> **قراءة الوكلاء الفرعيين للصور.** يقرأ الوكلاء الفرعيون الاستشاريون (explorer و oracle و designer وأعضاء المجلس) الملفات المرئية مباشرةً متى استطاعوا، ويمكنهم الإسناد إلى `@observer` عند حاجتهم إلى مساعدة. يتيح OpenCode v2.6.0 فما فوق مستويين من الوكلاء الفرعيين افتراضيًا، فلا حاجة إلى أي تجاوز. أما OpenCode v2.4.3–2.5.x فيحتاج إلى `"experimental": { "subagent_depth": 2 }` في تهيئة opencode لإتاحة القفزة الإضافية. ولا يزال OMOS يحصر إسناد هؤلاء الوكلاء في Observer وحده عند تفعيل Observer. ويبقى Fixer و observer غير قادرين على إنشاء وكلاء آخرين بحكم التصميم؛ ويستطيع مُوَلِّف Council فحص أدلة المستودع بأدوات للقراءة فقط، لكنه لا يستطيع الكتابة ولا تشغيل أوامر الصدفة (shell) ولا الإسناد.

<table>
  <tr>
    <td width="30%" align="center" valign="top" dir="rtl">
      <img src="img/observer.jpg" width="240" style="border-radius: 10px;">
      <br><sub><i>العين التي تقرأ ما يعجز عنه سواها.</i></sub>
    </td>
    <td width="70%" valign="top" dir="rtl" align="right">

**تحليل بصري للقراءة فقط** - يفسّر الصور ولقطات الشاشة وملفات PDF والرسوم التخطيطية. ويعيد ملاحظات منظَّمة إلى Orchestrator دون تحميل بايتات الملف الخام في نافذة السياق (context window) الرئيسية.

- الصور ولقطات الشاشة والرسوم التخطيطية ← أداة `read` (دعم أصلي للصور)
- ملفات PDF ← أداة `read` (تُمرَّر إلى النموذج بوصفها وسائط PDF، لا نصًّا مستخرجًا)
- **معطّل افتراضيًا** - فعّله بـ `"disabled_agents": []` وهيّئ نموذجًا يدعم الرؤية؛ والتثبيت بالخيار `--preset=opencode-go` يفعّله مع `opencode-go/mimo-v2.5`. في الوضع `"auto"` تتبع المرفقات قدرات نموذج الجولة الحالية: فالنماذج الداعمة للرؤية تقرؤها مضمَّنة، أما السلاسل غير الداعمة فتُحفظ مرفقاتها أصولًا في مساحة العمل وتُوجَّه إلى Observer عبر المسار؛ عيّن `"image_routing": "direct"` لإبقائها مضمَّنة دائمًا. ولا يشمل الحفظ والتوجيه التلقائيان سوى الصور الملصقة (PNG/JPEG/GIF/WebP)؛ أما ملفات PDF والصور التي تنتجها الأدوات فتبقى مضمَّنة، فأسندها بنفسك عبر المسار.

    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>الموجّه:</b> <a href="src/agents/observer.ts"><code>observer.ts</code></a>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النموذج الافتراضي:</b> <code>openai/gpt-6-luna</code> - <i>هيّئ نموذجًا يدعم الرؤية لتفعيله</i>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>النماذج الموصى بها:</b> <code>mimo-v2.5</code> <code>qwen3.5-plus</code>
    </td>
  </tr>
  <tr>
    <td colspan="2" dir="rtl" align="right">
      <b>إرشادات اختيار النموذج:</b> اختر نموذجًا يدعم الرؤية إذا أردت أن يقرأ الوكيل لقطات الشاشة والصور وملفات PDF وسائر الملفات المرئية.
    </td>
  </tr>
</table>

---

<a id="skills"></a>

## 🧩 المهارات

المهارات تعليمات قائمة على الموجّهات تُحقن في موجّه النظام الخاص بالوكيل لتوجيه
القرارات وسير العمل واستخدام الأدوات. وعلى خلاف خوادم MCP (وهي خوادم قيد التشغيل)،
لا تشغّل المهارة أي عملية — بل هي دليل عمل مركّز يفعّله الوكيل متى استدعت
المهمة ذلك. تسجّل الإضافة مهاراتها الثماني المضمَّنة داخل العملية عند التحميل —
وتُطبَّق التحديثات عند إعادة التشغيل، ولا يُنسَخ شيء إلى القرص. ويتجاوز مجلد مهارة
يحمل الاسم نفسه ضمن `~/.config/opencode/skills/` الإصدار المضمَّن.

| المهارة | الغرض | الوكيل الافتراضي | طريقة الاستدعاء |
|:-----:|---------|---------------|---------------|
| <img src="img/skills/codemap.webp" width="120" alt="Codemap artifact"><br>[`codemap`](src/skills/codemap/SKILL.md) | خرائط هرمية للمستودع تتيح للوكلاء فهم قواعد الشيفرة دون إعادة قراءة كل شيء | `orchestrator` | `run codemap` |
| <img src="img/skills/deepwork.webp" width="120" alt="Deepwork artifact"><br>[`deepwork`](src/skills/deepwork/SKILL.md) | سير عمل مستقل يمضي مرحلة بعد مرحلة (مخطط أولي ← هيكل ← تفصيل) لجلسات البرمجة الكبيرة عالية المخاطر، مع بوابة مراجعة واحدة لكل مرحلة | `orchestrator` | `/deepwork <task>` |
| <img src="img/skills/verification-planning.webp" width="120" alt="Verification Planning artifact"><br>[`verification-planning`](src/skills/verification-planning/SKILL.md) | يخطط مسار أدلة خاصًا بالمشروع قبل التغييرات غير البسيطة | `orchestrator` | تلقائيًا قبل الأعمال غير البسيطة |
| <img src="img/skills/simplify.webp" width="120" alt="Simplify artifact"><br>[`simplify`](src/skills/simplify/SKILL.md) | تبسيط يحافظ على السلوك لتحسين قابلية القراءة والصيانة | `oracle` | اطلب التبسيط أو أثناء المراجعة |
| <img src="img/skills/worktrees.webp" width="120" alt="Worktrees artifact"><br>[`worktrees`](src/skills/worktrees/SKILL.md) | أشجار عمل Git (worktrees) بوصفها مسارات برمجة معزولة وآمنة للأعمال الخطرة أو المتوازية | `orchestrator` | `work in a worktree` |
| <img src="img/skills/clonedeps.webp" width="120" alt="Clonedeps artifact"><br>[`clonedeps`](src/skills/clonedeps/SKILL.md) | يستنسخ مصدر الاعتماديات (dependencies) محليًا ليتمكن الوكلاء من فحص بواطن المكتبات | `orchestrator` | `clone dependencies` |
| <img src="img/skills/step-back.webp" width="120" alt="Step Back artifact"><br>[`step-back`](src/skills/step-back/SKILL.md) | يوقف تراكم الرقع المتتالية لإعادة تقييم الاتجاه واقتراح مسار أنظف | `orchestrator` | تلقائيًا عندما تبدأ الإصلاحات بالتكدّس |
| <img src="img/skills/deanchor.webp" width="120" alt="Deanchor artifact"><br>[`deanchor`](src/skills/deanchor/SKILL.md) | يعمّم انطلاقًا من الأمثلة بدلًا من نسخها مع تعديلات طفيفة | `orchestrator` | تلقائيًا عندما يتضمن الطلب أمثلة |
| <img src="img/skills/ai-estimates.webp" width="120" alt="AI Estimates artifact"><br>[`ai-estimates`](src/skills/ai-estimates/SKILL.md) | يقدّر مدة المهمة لإنسان يعمل بمساعدة الذكاء الاصطناعي، لا بمفرده | `orchestrator` | اسأل كم ستستغرق مهمة ما |
| <img src="img/skills/reflect.webp" width="120" alt="Reflect artifact"><br>[`reflect`](src/skills/reflect/SKILL.md) | يحوّل احتكاك سير العمل المتكرر إلى مهارات أو وكلاء أو تهيئة قابلة لإعادة الاستخدام | `orchestrator` | `/reflect` |
| <img src="img/skills/oh-my-opencode-slim.webp" width="120" alt="oh-my-opencode-slim artifact"><br>[`oh-my-opencode-slim`](src/skills/oh-my-opencode-slim/SKILL.md) | يهيّئ إعداد الإضافة نفسها ويحسّنه بأمان | `orchestrator` | اطلب تعديل إعدادك |

تعيين المهارات منح للصلاحيات — فلا يستطيع الوكيل تفعيل سوى المهارات التي مُنحت له.
هيّئها لكل وكيل عبر المصفوفة `skills` في `~/.config/opencode/oh-my-opencode-slim.json`:
قائمة صريحة، أو `"*"` لكل شيء، أو `"!skill-name"` لرفض مهارة واحدة.

راجع **[المهارات](docs/skills.md)** للاطلاع على التوثيق الكامل، أو تصفّح النظرة العامة
المصوّرة على
**[ohmyopencodeslim.com/skills](https://ohmyopencodeslim.com/skills)**.

---

<a id="companion"></a>

## 🖥️ تطبيق Companion (المرافق)

الشيفرة المصدرية للتطبيق الأصيل (native) وإصداراته: **[oh-my-opencode-companion](https://github.com/alvinunreal/oh-my-opencode-companion)**.
تحتفظ الإضافة بالمثبّت والمحدِّث وتكامل الحالة؛ وتبقى الأوامر
والتهيئة الحالية دون تغيير.

تطبيق Companion الاختياري نافذة حالة عائمة على سطح المكتب تعرض نشاط الوكلاء مباشرةً.
يعرض حالة الجلسة الحالية والوكلاء النشطين، فيسهل تتبّع
العمل في الخلفية بنظرة سريعة.

<div align="center">
  <img src="img/companion.gif" alt="Companion showing active agents" width="600">
  <p><i>Companion المرئي في أسفل يسار الشاشة.</i></p>
</div>

تطبيق Companion ليس جزءًا من التثبيت العادي. أضفه في أي وقت بعد تثبيت
الإضافة:

```bash
bunx oh-my-opencode-slim@latest companion install
```

ينزّل هذا الأمر الملف التنفيذي الأصلي لمنصتك ويعيّن
`"companion": { "enabled": true }` في تهيئتك. أعد تشغيل OpenCode في
جلسة TUI تفاعلية مع تحميل إضافة OMOS TUI وتفعيل `tui`؛ أما الخادم بلا واجهة (headless)
والأمر `opencode run` وجلسات ACP/المحرر فلا تشغّله.

راجع **[Companion](docs/companion.md)** للاطلاع على التهيئة والمواضع والأحجام وتفاصيل
التثبيت.

---

## 📚 التوثيق

استخدم هذا القسم كخريطة: ابدأ بالتثبيت، ثم انتقل إلى الميزات أو التهيئة أو الأمثلة على الإعدادات المسبقة بحسب حاجتك.

<a id="features-and-workflows"></a>

### ✨ الميزات وسير العمل

| المستند | ما يغطيه |
|-----|----------------|
| **[Council](docs/council.md)** | تشغيل عدة نماذج بالتوازي وتوليف إجابة واحدة — يُفعَّل بكلمات محفِّزة عبر إجراء وضع Council لدى Orchestrator |
| **[الوكلاء المخصصون](docs/configuration.md#custom-agents)** | عرّف متخصصيك بموجّهات ونماذج ووصول إلى MCP وقواعد إسناد مخصصة في Orchestrator |
| **[وكلاء ACP](docs/acp-agents.md)** | اربط وكلاء خارجيين متوافقين مع ACP مثل Claude Code ACP أو Gemini ACP بوصفهم وكلاء فرعيين قابلين للإسناد؛ ويُبثّ تقدّم الأدوات والخطط إلى TUI أثناء عملهم |
| **[تكامل Multiplexer](docs/multiplexer-integration.md)** | تابع عمل الوكلاء مباشرةً في أجزاء tmux أو Zellij أو Herdr أو Rex أو kitty أو WezTerm أو Orca، أو في علامات تبويب cmux-tui |
| **[Codemap](docs/skills.md#codemap)** | أنشئ خرائط شيفرة هرمية لفهم قواعد الشيفرة الكبيرة بسرعة أكبر |
| **[Clonedeps](docs/skills.md#clonedeps)** | استنسخ مصدر اعتماديات مختارة إلى مساحة عمل محلية متجاهَلة لفحصها |
| **[Worktrees](docs/skills.md#worktrees)** | استخدم مسارات `.slim/worktrees/` للعمل البرمجي المعزول المتوازي أو الخطِر |
| **[تبديل الإعدادات المسبقة](docs/presets/preset-switching.md)** | بدّل الإعدادات المسبقة لنماذج الوكلاء أثناء التشغيل عبر `/preset` |
| **[Interview](docs/interview.md)** | حوّل الأفكار الأولية إلى مواصفات Markdown منظَّمة عبر حوار أسئلة وأجوبة داخل المتصفح، ثم نفّذها بالأمر `/implement` |
| **[Companion](docs/companion.md)** | نافذة مرافقة عائمة للتحليل (parsing) والمساعدة والأنواع (types) |

### ⚙️ التهيئة والمرجع

| المستند | ما يغطيه |
|-----|----------------|
| **[دليل التثبيت](docs/installation.md)** | ثبّت الإضافة، واستخدم خيارات واجهة سطر الأوامر، وأعد تعيين التهيئة، وعالج مشكلات الإعداد |
| **[محوّل OpenCode 2](src/v2/codemap.md)** | عقود المضيف، وتشكيل الطلبات، والسياسة والتحقق |
| **[كفاءة وقت التشغيل](docs/runtime-efficiency.md)** | قراءات التهيئة المشتركة، والحقائق المحلية للطلب، وتحميل التنفيذ الاختياري والتحقق |
| **[التهيئة](docs/configuration.md)** | مواقع ملفات التهيئة، ودعم JSONC، وتجاوز الموجّهات، والمرجع الكامل للخيارات |
| **[سوق الوكلاء](docs/marketplace.md)** | تثبيت حزم الوكلاء من السوق وفحصها وتفعيلها وتحديثها |
| **[تخصيص المشروع](docs/configuration.md)** | وكلاء مخصصون خاصون بالمستودع، وتجاوز الموجّهات، ومهارات لكل وكيل، والأسبقية |
| **[التنسيق في الخلفية](docs/background-orchestration.md)** | نهج Orchestrator القائم على المجدوِل أولًا، المبني حول الوكلاء الفرعيين الأصليين العاملين في الخلفية |
| **[دليل المشرفين](docs/maintainers.md)** | قواعد فرز المشكلات (issues)، ومعاني التسميات (labels)، وتوجيه الدعم، وسير عمل صيانة المستودع |
| **[تقييمات المطوّرين](docs/evals.md)** | حزمة اختبار التوجيه والموثوقية على المستودع المستنسخ من المصدر، وتسجيل النقاط دون اتصال، وتحكيم النماذج الاستشاري |
| **[المهارات](docs/skills.md)** | مهارات مضمَّنة مثل `simplify`، `codemap`، `clonedeps`، `deepwork`، `verification-planning`، `step-back`، `deanchor`، `ai-estimates`، `reflect`، `worktrees`، و `oh-my-opencode-slim` |
| **[خوادم MCP](docs/mcps.md)** | `context7` و `gh_grep`، وكيفية عمل صلاحيات MCP لكل وكيل |
| **[الأدوات](docs/tools.md)** | ما تضيفه Slim: التحكم في المهام الخلفية، والبحث بـ `ast_grep`، و `webfetch` المحسَّن |

---

## 🏛️ المساهمون

<div align="center">
  <p><i>البنّاؤون ومصحّحو الأخطاء والكتّاب والجوّالون الذين استحقوا مكانهم في البانثيون.</i></p>
  <p><sub>كل مساهمة مدموجة تترك أثرًا في المملكة.</sub></p>

  <!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-156-orange.svg?style=flat-square)](#contributors-)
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
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

---

## دعم رفاهية الحيوان

إنّ Slim مجاني ومرخّص بموجب ترخيص MIT، وسيبقى كذلك. وبدلًا من الدفع، نطلب من المستخدمين الذين يجدونه مفيدًا أن يدعموا رفاهية الحيوان. تعمل الجمعيات الخيرية الموصى بها على إنهاء أشد الممارسات إيلامًا التي تواجهها الحيوانات في المزارع وعند الذبح: القتل دون صعق سليم، والجراحة دون تسكين للألم، والحبس الضيق. وتذهب التبرعات إليها مباشرةً.

- **[تبرّع](https://ohmyopencodeslim.com/donate)**: يفتح صفحة التبرع لجمعية خيرية تنشط في منطقتك.
- **[جميع الجمعيات الخيرية](https://ohmyopencodeslim.com/animals)**: قارن بين الخيارات واطّلع على أسباب اختيارها.
- **الاستخدام التجاري**: لا يفرض الترخيص أي التزام. وتُدعى الشركات التي تعتمد على Slim إلى تقديم تبرع سنوي.

---

## 📄 الترخيص

MIT

---

</div>
