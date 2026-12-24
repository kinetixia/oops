# oops po polsku

Claude dołożył wieżę, bramę i most. Brama wyszła krzywo. oops zabiera samą bramę, a wieża i most zostają.

## Instalacja

Potrzebujesz Claude Code, Node.js 20 lub nowszego i gita. Wpisz w Claude Code po kolei:

```text
/plugin marketplace add kinetixia/oops
```

```text
/plugin install oops@oops
```

Uruchom Claude Code ponownie. Od tej chwili każda zmiana jest zapamiętywana. Wcześniejszych zmian oops nie zna.

## Jak używać

Pisz zwyczajnie, komendy nie są potrzebne.

| Napisz | Co się stanie |
| --- | --- |
| „cofnij to, co zrobiłeś z zapisem” | zniknie tylko ta zmiana |
| „zostaw nowe menu, ale wywal animację” | zniknie tylko jedna część zmiany |
| „przywróć skasowany plik” | plik wróci |
| „przywróć ten plik do stanu sprzed sklepu” | plik będzie dokładnie taki jak wtedy |
| „co zmieniłeś?” | jedna lista wszystkich zmian z polecenia |
| „wcześniej działało, co to zepsuło?” | znajdzie krok |
| „pokaż oś czasu” | otworzy stronę z krokami |
| „cofnij to cofnięcie” | zmiana wróci |

Na osi czasu niebieski to Claude, zielony to subagent, a szary to Ty. Kliknij polecenie, żeby wybrać wszystkie jego kroki. Możesz też cofnąć jeden plik albo jeden fragment kroku.

Gdy późniejszy krok zmienił te same linijki, oops niczego nie rusza i mówi, który to krok. Ty decydujesz, czy cofnąć oba. Zmiany w sąsiednich linijkach sobie nie przeszkadzają, a plik może mieć już inną nazwę. Powrót do dawnego stanu też się zatrzyma, jeśli zabrałby Twoją własną pracę.

## Czego nie cofnie

- Luźnych plików poza folderem projektu. Zmiana w innym projekcie z gitem jest zapamiętywana w tamtym projekcie.
- Rzeczy, które nie są plikami: wysłanego `git push`, bazy danych, wdrożenia, wiadomości, zainstalowanych programów.
- Plików większych niż 100 MB, folderów z `.gitignore` (np. `node_modules`) i osobnych repozytoriów w środku projektu.
- Twoja zmiana zrobiona w trakcie działania komendy liczy się jako część tej komendy.
- To nie jest kopia zapasowa, bo historia leży na tym samym dysku.

## Prywatność

Nic nie jest wysyłane. Historia leży w `~/.oops/` na Twoim komputerze przez 30 dni. Są w niej też kopie małych ignorowanych plików, np. `.env`. Ich treść nigdy nie jest pokazywana. Jeden plik, np. z hasłem, usuniesz z całej historii poleceniem `node ścieżka/do/oops/cli/oops.mjs forget --file .env --yes` w folderze projektu. Ustaw `OOPS_IGNORED=off`, jeśli nie chcesz ich zapamiętywać, albo `OOPS=off`, żeby wyłączyć wszystko.

Nie sprawdzono jeszcze działania na Windowsie i macOS.
