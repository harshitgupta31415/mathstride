export const config={
  "slug": "mathstride",
  "fields": [
    {
      "id": "series",
      "label": "Ordered observations",
      "value": "10, 12, 14, 16, 18, 20, 22, 24, 30, 31, 32, 33",
      "kind": "text",
      "rows": 6
    },
    {
      "id": "initial",
      "label": "Initial training rows",
      "value": 4,
      "kind": "number",
      "min": 2,
      "max": 50000,
      "step": 1
    },
    {
      "id": "horizon",
      "label": "Forecast horizon",
      "value": 2,
      "kind": "number",
      "min": 1,
      "max": 50000,
      "step": 1
    },
    {
      "id": "width",
      "kind": "number",
      "label": "Rolling statistics · window width",
      "value": 3,
      "min": 1,
      "max": 50000
    }
  ]
}
