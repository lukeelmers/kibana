# Deploy tracker

A community app: how many deploys went out in the last day, and the latest ones by service. It reads
a `deploys` index with `@timestamp`, `service.name`, `version` and `status` fields.

```
manifest.yml
img/icon.svg
kibana/custom_app/deploy-tracker.json   the app, shown in the navigation
```
