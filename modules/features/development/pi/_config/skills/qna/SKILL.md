---
name: qna
description: Ask the unanswered questions from the previous assistant message with questionnaire. Use for /qna, /skill:qna, or when the user asks to answer a previous message through the question UI.
---

# Questions from the previous message

Use the latest substantive assistant message before this request as the source.
If the user names another message or topic, use that source instead.

1. Find the unanswered questions and explicit requests for a decision in that message.
   Do not repeat questions that the user already answered.
   If no questions remain, say so and stop. Do not invent a new question.
2. Keep the original choices, constraints, and recommendations.
   Put a short context summary in each question's `prompt`.
   Preserve identifiers that the user can use to refer to the original choices.
3. Call `questionnaire`. Ask one question by default.
   Batch questions only when their answers are independent.
   Ask dependent questions after the prerequisite answer. Do not drop remaining questions.
4. Summarize the answers and any context that the user supplied.
   Continue only within the permission that those answers give.
   Cancellation is not approval.

## Tool shape

Each call takes a `questions` array. Each question needs a unique `id`, a
`prompt`, and an `options` array. Use `label` for a short page title.
Each option needs a `value` and a `label`. Put its explanation in `description`.

Use `allowOther: true` to permit an alternative answer.
When the source asks for text without choices, use `options: []` and
`allowOther: true`. Do not add a generic feedback question: every question
requires an answer before the user can submit the questionnaire.

Users can press Tab on a predefined choice to add context below it.
Enter submits the choice and context together. Read both the selected answer
and its `context` field. Do not create an extra question or answer option
just to collect that context.
