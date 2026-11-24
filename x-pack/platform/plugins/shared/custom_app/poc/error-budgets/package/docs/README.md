# Error budgets

A community app: the share of failed requests per service this month, against a 99.9% target. It
reads `logs-*` documents with `service.name` and `http.response.status_code` fields.

```
manifest.yml
img/icon.svg
kibana/custom_app/error-budgets.json   the app
```
