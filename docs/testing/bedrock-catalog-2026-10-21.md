# Amazon Bedrock: каталог кандидатов для тестов

Дата сверки: **2026-10-21**. Это срез публичного каталога AWS, не подтверждение доступа конкретного аккаунта и не результат теста качества моделей.

Полный официальный [каталог моделей](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference-supported-models-features.html), [карточки Qwen](https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards-qwen.html), [карточка Kimi K2.5](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-moonshot-ai-kimi-k2-5.html) и [цены AWS](https://aws.amazon.com/bedrock/pricing/).

## Короткий список

On-Demand / Standard, регионы США N. Virginia (`us-east-1`), Ohio (`us-east-2`), Oregon (`us-west-2`), USD за 1 млн токенов. Цена входа и выхода указана отдельно; налоги, дополнительные сервисы и другие тарифные уровни не включены.

| Модель | Вход | Выход | Назначение для будущего теста |
|---|---:|---:|---|
| Qwen3 Next 80B A3B | $0.15 | $1.20 | Первый недорогой кандидат для текстовых сценариев |
| Qwen3 Coder Next | $0.50 | $1.20 | Сценарии программирования и работы с кодом |
| Qwen3 VL 235B A22B | $0.53 | $2.66 | Сценарии с изображениями и визуальными документами |
| Kimi K2.5 | $0.60 | $3.00 | Второй кандидат для текстовых и визуальных сценариев |

Тарифы взяты со страницы [Amazon Bedrock Pricing](https://aws.amazon.com/bedrock/pricing/), разделы Qwen и Moonshot AI. Это предложения для будущего сравнения, а не установленный рейтинг качества. В других регионах цены отличаются. Не заменять Standard на Batch/Flex ради более низкой цифры без изменения описания теста.

Название семейства само по себе не гарантирует экономию: на той же странице AWS Kimi 3 имеет Standard $3/$15 при Global CRIS и $3.30/$16.50 при US CRIS. Для недорогого исходного сравнения выбран Kimi K2.5, а не просто «последний Kimi».

## Точные идентификаторы

Для текущего пути Arni через `bedrock-runtime` / Converse:

| Модель | Model ID | Окно / максимальный выход по карточке AWS |
|---|---|---|
| Qwen3 Next 80B A3B | `qwen.qwen3-next-80b-a3b` | 256K / 8K |
| Qwen3 Coder Next | `qwen.qwen3-coder-next` | 256K / 16K |
| Qwen3 VL 235B A22B | `qwen.qwen3-vl-235b-a22b` | 256K / 8K |
| Kimi K2.5 | `moonshotai.kimi-k2.5` | 256K / 16K |

Источники: карточки [Qwen3 Next](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-next-80b-a3b.html), [Coder Next](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-coder-next.html), [VL](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-vl-235b-a22b.html), [Kimi](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-moonshot-ai-kimi-k2-5.html). Идентификаторы OpenRouter с `/` к этому маршруту не относятся. У Mantle идентификаторы могут отличаться: сверять endpoint вместе с model ID. Нативный предел выхода не равен установленному приложением пределу ответа.

## Доступ AWS и готовность Arni

Проверка существующего профиля `arni-bedrock-audit` через STS в `us-east-1` вернула `Your session has expired. Please reauthenticate using 'aws login'.` Новая авторизация не запускалась. Поэтому статус «доступно вашему AWS-аккаунту» на эту дату **не подтверждён**. Сохранённый старый `data/bedrock-models.json` не заменяет живую проверку. Платных inference-вызовов при составлении этого каталога не было.

В исходниках backend уже есть отдельные карточки Qwen с окнами контекста и регионами. Для Kimi K2.5 отдельной карточки в `modelCapabilities.ts` пока нет: общий fallback окна 32768 не доказывает поддержку её настоящего окна 256K. Перед живым сценарием проверить карточку, цену, совместимость инструментов и выдачу модели аккаунту в Arni; одного присутствия у AWS недостаточно. В этом изменении модели не включались и бюджеты не менялись.

Следующая техническая последовательность после восстановления AWS-сессии: прочитать региональный список моделей и `get-foundation-model-availability`; проверить права runtime и доступ в Arni; затем отдельно провести согласованный короткий платный smoke-тест и новый пользовательский прогон. Результаты записать в [версионный журнал](README.md).

Доступ пользователя из России этим каталогом не подтверждён: нужен отдельный тест клиента, региона AWS, условий сервиса и конечного маршрута. Успешный запрос из другой страны не выдавать за проверку России.
