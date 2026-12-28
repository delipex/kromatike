# Luta em tempo real — como funciona e como voltar atrás

**Hoje: publicada e desligada (b152).** Todos lutam em turnos. Quem abre o jogo com `?tempo-real` no fim do endereço luta ao vivo; em grupo, cada um precisa abrir assim.

## Voltar para os turnos

As duas lutas moram no jogo ao mesmo tempo. A de turnos não foi apagada nem mudada.

| Quero | Faço |
|---|---|
| Testar a luta ao vivo só no meu aparelho | Abro o jogo com `?tempo-real` no fim do endereço |
| Ligar para todos | Em `src/tempo-real.js`, no topo: `const LUTA_EM_TEMPO_REAL = true;`, subo a versão e publico só o site |
| Ver os turnos só no meu aparelho, com ela ligada | Abro o jogo com `?turnos` no fim do endereço |
| Voltar para todos | Em `src/tempo-real.js`, no topo: `const LUTA_EM_TEMPO_REAL = false;`, subo a versão e publico só o site |
| Jogar fora o trabalho inteiro | O jogo de antes está guardado na marca `turnos-b151` e no ramo `melhorias` |

- Não há mudança no banco de dados: nenhum SQL para desfazer.
- O servidor aceita os dois jeitos ao mesmo tempo. Quem estiver com a página antiga aberta continua lutando em turnos até recarregar.
- Nível, itens, XP, missões e habilidades são os mesmos nos dois. Voltar não tira nada de ninguém.
- A Torre do Prisma continua em turnos.

## O que muda para quem joga

- A luta acontece no próprio mapa, sem tela separada.
- Tocar no monstro: o personagem chega perto e bate sozinho a cada 2 segundos.
- As 6 habilidades continuam na barra. Um turno virou 6 segundos, e a energia volta aos poucos.
- O golpe forte marca o chão por cerca de 2 segundos antes de cair.
- O monstro percebe quem chega a 3 casas (chefe, 4) e vai atrás. Nas masmorras são 4 casas (chefe, 5). Os de nível abaixo de 6 e os fracos demais para o seu nível só brigam se você começar.
- Se ele se afastar mais de 10 casas da casa dele (12 para chefe), desiste, volta e recupera toda a vida.
- Quem está parado não revida sozinho. Assim ninguém deixa o personagem caçando sem jogar.

## Em grupo

- Alguém do grupo a até 20 casas do monstro: a luta já abre para todos.
- Quem chega a 8 casas entra sozinho na luta. De mais longe, entra tocando no monstro. Dá para entrar no meio.
- Quem cai fica no chão e ganha o prêmio se o grupo vencer. Quem não atacou nem usou habilidade não ganha.
- Quem se afasta mais de 16 casas dos monstros, ou toca em "Sair", deixa a luta com a vida que tinha.

## Por dentro

- `src/tempo-real.js` (`TEMPO`): o relógio da luta, em passos de 50 ms, com as mesmas regras de `src/regras.js`. Mesmo começo e mesmas ordens dão sempre o mesmo resultado.
- `src/luta-viva.js` (`LutaViva`): a luta desenhada no mapa. Só olha o estado, nunca mexe nele.
- `src/sala-viva.js` (`SalaViva`): o grupo no lado de cada aparelho. O que a própria pessoa faz vale na hora; a ordem de um aliado chega depois, e a luta é refeita desde aquele instante.
- `src/acoes.js`: `iniciarCombate` com `vivo: true` e `refazerAoVivo`. O servidor refaz a luta inteira antes de dar o prêmio.
- `supabase/funcao-entrada.js`, ação `lutaViva`: guarda o começo e a lista de ordens na mesma tabela de salas, e avisa os outros pelo mesmo canal da luta em grupo de antes.

- A linha da luta, lida a cada toque, fica pequena. O começo, a ficha de quem entrou e as ordens antigas vão para linhas à parte ("peças", tipo `peca`), que só quem entra e o fim da luta leem. Somem sozinhas em uma hora.
- Dois do grupo que encostam no mesmo monstro no mesmo instante caem na mesma luta (linha do tipo `trava`, que dura o tempo de abrir).

Gasto: sozinho, 2 pedidos por luta. Em grupo de 4, por minuto e somando os quatro: cerca de 165 pedidos, 700 mensagens ao vivo e 1,2 MB de dados.

## Quando o aparelho e o servidor não concordam

O aparelho conta ao servidor como a luta terminou para ele. Se não bater com a conta do servidor, ou se a tela deu erro no meio, a luta inteira fica guardada por uma semana na tabela de salas, com o tipo `falha` (no máximo 30). Vale o resultado do servidor. Para ver: `select id, dados from prizmax_salas where dados->>'tipo' = 'falha'`.

## Testar neste computador

- `node tools/testar-luta.cjs 200`: robôs em grupo que fecham a página, somem, saem, trocam de luta, dormem e tocam sem parar, com internet ruim. Tem de terminar em "Tudo certo". Com `calmo` no fim, todos jogam direito, para medir o gasto.
- `node docs/prototipo/vivo.js` é o jogador simulado, usado para medir o equilíbrio.
- `node supabase/montar-funcao.js` e depois, com `ATRASO=1` e `LUTA="solaria,14,76,22"`, `node tools/simular-online.cjs`: quatro contas prontas ao lado de um chefe em `http://localhost:8090/quatro?tempo-real`.
